// Voice: "Hey Nova" (WakeNet10) + the Luganda commands, recognised by our own TFLite model (kws.h, trained in
// IEEE/tools/luganda-kws) instead of MultiNet, which only knows English sounds. Straight on esp-sr 2.6 (no Arduino wrapper),
// so the audio front end can run in its high-performance mode with noise suppression, voice activity
// detection and automatic gain control: all of which help a lot with a single INMP441 in a real room.
//
//   feed task   (core 0): I2S microphone → AFE
//   detect task (core 1): AFE → wake word → wait for speech → 3 s of it → the model → a command; then listens for
//                         another one until VOICE_COMMAND_TIMEOUT_MS passes with nothing → back to the wake word
// Events go to the firmware through one callback, from the detect task.
// The phrases the model's labels map to can change while it runs (an appliance added from the app): setCommands()
// hands over a new list and the detect task takes it between two commands.
#pragma once
#include <Arduino.h>
#include "ESP_I2S.h"
#include "esp_afe_sr_iface.h"
#include "esp_afe_sr_models.h"
#include "esp_afe_config.h"
#include "esp_wn_iface.h"
#include "esp_wn_models.h"
#include "model_path.h"
#include "kws.h"
#include <algorithm>
#include "mbedtls/base64.h"

// ---------------------------------------------------------------- tuning (change after trying it in the room)
#define VOICE_HIGH_PERF        true     // high-performance front end (more PSRAM and CPU, better in noise)
#define VOICE_WAKE_SENSITIVE   true     // true: DET_MODE_95 (wakes more easily); false: DET_MODE_90 (fewer false wakes)
// Noise suppression, AGC and output gain are left at Espressif's own settings for speech commands (printed at
// start-up): with VOICE_MIC_GAIN the level is right already, and more gain on top only adds noise.
#define VOICE_MIC_GAIN         16       // microphone gain: 1, 2, 4, 8, 16, 32 or 64. The INMP441 gives 24 bits; speech
                                        // sits ~40 dB under full scale, too quiet for the wake word without this.
                                        // Watch "[mic] loudest" on the serial monitor: normal talking should reach
                                        // roughly 20-60%. Hitting 100% often: lower it. Under 10%: raise it.
#define VOICE_COMMAND_TIMEOUT_MS 6000   // how long it listens for a command after "Hey Nova" (and after each command)
#define VOICE_LOG_MIC          true     // every 10 s, the loudest sound the microphone heard, on the serial monitor
#define VOICE_KWS_THRESHOLD    0.50f    // how sure the Luganda model must be of a phrase, 0-1: lower acts on more, and
                                        // on more mistakes. The serial monitor shows its guess and % for each try.
#define VOICE_PREROLL_MS       1500     // audio kept from before the voice detector fires: it can be over half a second late
#define VOICE_LEAD_MS          500      // the window starts this long before the speech it finds (training: 0.1-0.8 s);
                                        // soft first sounds (the "z" of "zikiza") are found a little late
#define VOICE_BEEP_MS          450      // after a command: its two beeps (and their echo) aren't the next command
#define VOICE_EXTRA_MS         2500     // if the detector fired early (on a beep, a breath), it records up to this much
                                        // longer, so the window can start at the speech instead
#define VOICE_FOLLOWUP_MS      4000     // after a command: this long to start another one, then back to "Hey Nova"
#define VOICE_MIN_SPEECH_MS    300      // a window with less speech than this was a noise: ignored, timer unchanged
#define VOICE_DUMP_WINDOW      false    // send each 3.5 s window over serial ("[dump] " + base64), to check it on the laptop

struct VoiceCmd {
  int command_id;
  char str[64];
  const char* phonemes;   // (MultiNet's alphabet in ../home-node-s3; unused here: the TFLite model knows the phrases)
};

namespace voice {

enum Event { WAKE, COMMAND, TIMEOUT };
typedef void (*Callback)(Event ev, int command_id, const char* phrase);   // phrase: COMMAND only

static const esp_afe_sr_iface_t* afe = nullptr;
static esp_afe_sr_data_t* afeData = nullptr;
static I2SClass* mic = nullptr;
static Callback cb = nullptr;
static const VoiceCmd* cmds = nullptr;
static int cmdCount = 0;
static char wakeModel[32] = "", cmdModel[32] = "";
static volatile bool dumpOn = VOICE_DUMP_WINDOW;          // also: type "dump on" / "dump off" on the serial monitor
static const VoiceCmd* volatile nextCmds = nullptr;   // a new list waiting to be loaded
static volatile int nextCount = 0;
static volatile bool running = false;
static volatile int32_t peak = 0;        // the loudest sample since takePeak()
static volatile uint32_t wakes = 0;      // wake words heard since start-up
static volatile bool hearing = false;    // someone is saying a command: it's being recorded and recognised
static volatile uint32_t deadline = 0;   // millis() when it gives up waiting for a command (the face's countdown)
static volatile uint32_t fedSamples = 0, fetchedSamples = 0;   // how far the detect task is behind the microphone
// The model hears the microphone itself, not the front end's output: the front end's gain control and noise
// suppression swallow the first half second of a command said soon after another (the "zi" of "zikiza"), and the
// model was trained on plain audio anyway. The front end still finds "Hey Nova" and says when someone talks.
static const uint32_t RAW_N = 1u << 18;                 // 16.4 s of it (a power of two: the counters can wrap)
static int16_t* rawRing = nullptr;                       // sample k of the microphone is at rawRing[k % RAW_N]
static void copyRaw(int16_t* dst, uint32_t from, int len) {
  for (int i = 0; i < len; i++) dst[i] = rawRing[(from + i) & (RAW_N - 1)];
}
static int lagMs() { return (int)(fedSamples - fetchedSamples) / 16; }
static TaskHandle_t feedTaskH = nullptr, detectTaskH = nullptr;
// memory, for the serial monitor: internal RAM and PSRAM (free now / lowest ever / biggest free block), and how much
// stack the two voice tasks have never used
static void memReport() {
  Serial.printf("[mem] internal %u free (lowest %u, biggest block %u); PSRAM %u free (lowest %u); stack spare: feed %u, detect %u bytes\n",
    (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL), (unsigned)heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL),
    (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL), (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM),
    (unsigned)heap_caps_get_minimum_free_size(MALLOC_CAP_SPIRAM),
    feedTaskH ? (unsigned)uxTaskGetStackHighWaterMark(feedTaskH) : 0, detectTaskH ? (unsigned)uxTaskGetStackHighWaterMark(detectTaskH) : 0);
}
static int takePeak() { int p = peak; peak = 0; return p > 32767 ? 32767 : p; }

// the phrases the model's labels map to (an appliance added from the app may change the list): just kept
static int loadCommands(const VoiceCmd* commands, int count) { cmds = commands; cmdCount = count; return count; }

// A new list of phrases (it must stay unchanged until pending() is false again). Before begin(), or when the
// speech engine isn't running, it's simply used from then on.
static void setCommands(const VoiceCmd* commands, int count) {
  if (!running) { cmds = commands; cmdCount = count; return; }
  nextCount = count;
  nextCmds = commands;
}
static bool pending() { return nextCmds != nullptr; }   // a list handed over but not loaded yet

static void feedTask(void*) {
  int chunk = afe->get_feed_chunksize(afeData);       // samples per channel
  int channels = afe->get_feed_channel_num(afeData);  // 1: the microphone
  int samples = chunk * channels;
  size_t bytes = samples * sizeof(int32_t);              // the microphone's raw 32-bit slots
  int32_t* raw = (int32_t*)heap_caps_malloc(bytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
  int16_t* buf = (int16_t*)heap_caps_malloc(samples * sizeof(int16_t), MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
  // 24-bit audio sits in the top of each 32-bit slot: shift by less than 16 to keep the gain
  int shift = 16;
  for (int g = VOICE_MIC_GAIN; g > 1 && shift > 8; g >>= 1) shift--;
  for (;;) {
    size_t got = 0;
    while (got < bytes) {
      size_t n = mic->readBytes((char*)raw + got, bytes - got);
      if (n == 0) vTaskDelay(1);
      got += n;
    }
    int32_t loud = 0;
    for (int i = 0; i < samples; i++) {
      int32_t v = raw[i] >> shift;
      if (v > 32767) v = 32767; else if (v < -32768) v = -32768;
      buf[i] = (int16_t)v;
      if (v < 0) v = -v;
      if (v > loud) loud = v;
    }
    if (loud > peak) peak = loud;
    uint32_t at = fedSamples;
    for (int i = 0; i < chunk; i++) rawRing[(at + i) & (RAW_N - 1)] = buf[i * channels];
    afe->feed(afeData, buf);
    fedSamples = at + chunk;
  }
}

static int commandFor(const char* phrase) {          // the firmware's command id for one of the model's phrases
  for (int i = 0; i < cmdCount; i++) if (!strcmp(cmds[i].str, phrase)) return cmds[i].command_id;
  return -1;
}

// Where the command starts in buf[0..len): the detector fired at sample `trig`, but it can be late (then the
// start of the first word, e.g. the "zi" of "zikiza", is already past) or early (on its own beeps). Find the
// first stretch of real speech from `from` on (at least 140 ms loud in 260 ms: a 70 ms beep isn't), then walk
// back over it, through pauses under 160 ms, to where it began. `from`: when it last decided something (the wake
// word, a command), so "Nova" and the last command aren't in it.
static int speechStart(const int16_t* buf, int len, int trig, int from) {
  const int F = 320, nf = len / F;                     // 20 ms frames
  static uint16_t e[600];                              // (detect task only)
  static uint16_t sorted[600];
  int f0 = from / F;
  for (int k = 0; k < nf && k < 600; k++) {
    uint32_t sum = 0;
    for (int i = 0; i < F; i++) { int v = buf[k * F + i]; sum += v < 0 ? -v : v; }
    e[k] = sum / F;
  }
  int m = 0;
  for (int k = f0; k < nf && k < 600; k++) sorted[m++] = e[k];
  if (m < 20) return -1;
  // the room's level: the quietest quarter of what was heard
  std::nth_element(sorted, sorted + m / 4, sorted + m);
  const int thr = sorted[m / 4] * 5 / 2 + 40;
  int seed = -1;
  for (int k = f0; k + 13 <= nf && k < 600 - 13; k++) {
    int loud = 0;
    for (int j = 0; j < 13; j++) loud += e[k + j] > thr;
    if (e[k] > thr && loud >= 7) { seed = k; break; }
  }
  if (seed < 0) return -1;
  int first = seed, gap = 0;
  for (int k = seed - 1; k >= f0; k--) {
    if (e[k] > thr) { first = k; gap = 0; } else if (++gap > 8) break;
  }
  return first * F;
}

// the audio it captured, for the laptop (tools/luganda-kws/record.py --board): "[dump] begin <samples> <start>"
static void dump(const int16_t* buf, int samples, int start) {
  const size_t bytes = samples * sizeof(int16_t), chunk = 3000;   // 3000 bytes → 4000 base64 characters a line
  static unsigned char line[4100]; size_t outLen = 0;
  Serial.printf("[dump] begin %d %d\n", samples, start);
  for (size_t o = 0; o < bytes; o += chunk) {
    size_t len = bytes - o < chunk ? bytes - o : chunk;
    if (mbedtls_base64_encode(line, sizeof line - 1, &outLen, (const unsigned char*)buf + o, len) == 0) {
      line[outLen] = 0; Serial.printf("[dump] %s\n", (const char*)line);
    }
  }
  Serial.println("[dump] end");
}

static void detectTask(void*) {
  const int window = kws::WINDOW, pre = VOICE_PREROLL_MS * 16, lead = VOICE_LEAD_MS * 16;
  const int cap = pre + window + VOICE_EXTRA_MS * 16;
  int16_t* win = (int16_t*)heap_caps_malloc(cap * sizeof(int16_t), MALLOC_CAP_SPIRAM);
  bool listening = false, capturing = false, armed = false;
  int quietMs = 0, speechMs = 0, start = -1, onset = -1, filled = 0;
  int sinceMs = 0;                                     // audio heard since the wake word or the last command
  uint32_t until = 0;
  uint32_t fromAt = 0, bufAt = 0, trigAt = 0, needAt = 0;   // microphone sample counts (rawRing)
  for (;;) {
    afe_fetch_result_t* res = afe->fetch(afeData);
    if (!res || res->ret_value == ESP_FAIL) continue;
    int n = res->data_size / sizeof(int16_t), ms = n / 16;
    fetchedSamples = fetchedSamples + n;
    uint32_t now = millis();

    if (!listening && nextCmds) {                       // new phrases, while nobody is mid-command
      int added = loadCommands(nextCmds, nextCount);
      nextCmds = nullptr;
      Serial.printf("[voice] %d phrases now\n", added);
    }
    if (!listening) {
      if (res->wakeup_state == WAKENET_DETECTED) {
        listening = true; capturing = false; armed = false;
        wakes = wakes + 1; sinceMs = 0; until = now + VOICE_COMMAND_TIMEOUT_MS; deadline = until;
        quietMs = speechMs = 0; fromAt = fedSamples - 200 * 16;   // (the front end is a little behind the mic)
        afe->disable_wakenet(afeData);
        cb(WAKE, -1, nullptr);
      }
      continue;
    }

    bool speech = res->vad_state == VAD_SPEECH;
    if (!capturing) {
      // the end of "Nova" is still speech: wait for a pause (or 0.6 s) before a new start counts
      if (!armed) {
        quietMs = speech ? 0 : quietMs + ms; sinceMs += ms;
        armed = (quietMs >= 200 || sinceMs > 600)      // (audio time: after a command it catches up fast)
                && (int32_t)(fedSamples - fromAt) >= 0;  // and not during its own beeps
      } else if (speech) {
        capturing = true; hearing = true; speechMs = 0; start = -1;
        trigAt = fedSamples; bufAt = trigAt - pre; needAt = trigAt + window;
      } else if ((int32_t)(now - until) > 0) {          // nothing said: back to the wake word
        listening = false;
        afe->enable_wakenet(afeData);
        cb(TIMEOUT, 0, nullptr);
      }
      continue;
    }

    if (speech) speechMs += ms;
    if ((int32_t)(fedSamples - needAt) < 0) continue;  // not all of it yet
    filled = needAt - bufAt;
    copyRaw(win, bufAt, filled);

    if (start < 0) {                                    // 3.5 s since the detector fired: where did the speech start?
      if (speechMs < VOICE_MIN_SPEECH_MS) {             // a knock, a cough, a door: not speech. The timer runs on
        capturing = false; hearing = false; quietMs = 0; fromAt = fedSamples;
        Serial.printf("[voice] a short noise (%d ms of speech), ignored\n", speechMs);
        continue;
      }
      const int trig = trigAt - bufAt, from = (int32_t)(fromAt - bufAt) > 0 ? (int)(fromAt - bufAt) : 0;
      onset = speechStart(win, filled, trig, from);
      if (onset < 0) {                                  // nothing like a word in it: a noise. The timer runs on
        capturing = false; hearing = false; quietMs = 0; fromAt = fedSamples;
        Serial.println("[voice] no speech in it, ignored");
        if (dumpOn) dump(win, filled, 0);
        continue;
      }
      start = onset - lead;
      if (start < from) start = from;                  // ("Nova", or the last command, before that)
      if (start < 0) start = 0;
      if (start > cap - window) start = cap - window;
      if (start + window > filled) { needAt = bufAt + start + window; continue; }   // it started late: record the rest
    }

    // what was said? 3.5 s from just before the speech started
    capturing = false; quietMs = 0;
    Serial.printf("[voice] speech starts %+d ms from the detector\n", (onset - (int)(trigAt - bufAt)) / 16);
    kws::Result r = kws::classify(win + start);        // the window starts VOICE_LEAD_MS before it, like in training
    if (dumpOn) dump(win, filled, start);
    hearing = false;
    const char* best = r.label >= 0 ? KWS_LABELS[r.label] : "?";
    const char* next = r.secondLabel >= 0 ? KWS_LABELS[r.secondLabel] : "?";
    int id = r.label >= 2 ? commandFor(best) : -1;
    if (r.label >= 2 && r.p >= VOICE_KWS_THRESHOLD && id >= 0) {
      Serial.printf("[voice] heard \"%s\" (p=%.2f; or \"%s\" %.2f) in %u ms\n", best, r.p, next, r.second, (unsigned)r.ms);
      until = millis() + VOICE_FOLLOWUP_MS; deadline = until;
      cb(COMMAND, id, best);           // a moment for another command, then back to the wake word
      armed = false; sinceMs = 0; fromAt = fedSamples + VOICE_BEEP_MS * 16;   // (re-armed after its beeps)
    } else {
      Serial.printf("[voice] heard someone, but not a command it knows (best guess \"%s\" p=%.2f; then \"%s\" %.2f) in %u ms\n",
                    best, r.p, next, r.second, (unsigned)r.ms);
      listening = false;                               // said something it doesn't know: "?", back to the wake word
      afe->enable_wakenet(afeData);
      cb(TIMEOUT, 1, nullptr);
    }
  }
}

// Returns false (and says why on Serial) if the models aren't there or something won't start.
static bool begin(I2SClass& i2s, const VoiceCmd* commands, int count, Callback callback) {
  mic = &i2s; cmds = commands; cmdCount = count; cb = callback;

  srmodel_list_t* models = esp_srmodel_init("model");
  if (!models || models->num == 0) { Serial.println("[voice] no models in the \"model\" partition"); return false; }

  // audio front end
  afe_config_t* cfg = afe_config_init("M", models, AFE_TYPE_SR, VOICE_HIGH_PERF ? AFE_MODE_HIGH_PERF : AFE_MODE_LOW_COST);
  if (!cfg) { Serial.println("[voice] AFE config failed"); return false; }
  cfg->aec_init = false;                   // no speaker reference channel
  cfg->se_init = false;                    // one microphone
  cfg->vad_init = true;
  Serial.printf("[voice] front end: noise suppression %s, AGC %s (%d dB), output gain %.1f\n", cfg->ns_init ? "on" : "off",
                cfg->agc_init ? "on" : "off", cfg->agc_compression_gain_db, cfg->afe_linear_gain);
  cfg->wakenet_init = true;
  cfg->wakenet_mode = VOICE_WAKE_SENSITIVE ? DET_MODE_95 : DET_MODE_90;
  cfg->afe_perferred_core = 0;
  cfg->memory_alloc_mode = AFE_MEMORY_ALLOC_MORE_PSRAM;
  if (cfg->wakenet_model_name) strlcpy(wakeModel, cfg->wakenet_model_name, sizeof wakeModel);
  afe = esp_afe_handle_from_config(cfg);
  afeData = afe ? afe->create_from_config(cfg) : nullptr;
  afe_config_free(cfg);
  if (!afeData) { Serial.println("[voice] AFE didn't start (out of memory?)"); return false; }

  // commands: our TFLite model (kws.h), not MultiNet
  if (!kws::begin()) return false;
  strlcpy(cmdModel, "luganda-kws (TFLite)", sizeof cmdModel);
  int added = loadCommands(commands, count);

  Serial.printf("[voice] wake word model %s, commands %s with %d phrases (threshold %.2f), %s front end, mic gain x%d\n",
                wakeModel, cmdModel, added, VOICE_KWS_THRESHOLD, VOICE_HIGH_PERF ? "high-performance" : "low-cost", VOICE_MIC_GAIN);

  rawRing = (int16_t*)heap_caps_calloc(RAW_N, sizeof(int16_t), MALLOC_CAP_SPIRAM);
  if (!rawRing) { Serial.println("[voice] no PSRAM for the microphone buffer"); return false; }
  running = true;
  xTaskCreatePinnedToCore(feedTask, "voice feed", 4 * 1024, nullptr, 5, &feedTaskH, 0);
  xTaskCreatePinnedToCore(detectTask, "voice detect", 8 * 1024, nullptr, 5, &detectTaskH, 1);
  return true;
}

}  // namespace voice
