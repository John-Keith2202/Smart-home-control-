// Voice: "Hey Nova" (WakeNet10) + English commands (MultiNet7), straight on esp-sr 2.6 (no Arduino wrapper),
// so the audio front end can run in its high-performance mode with noise suppression, voice activity
// detection and automatic gain control: all of which help a lot with a single INMP441 in a real room.
//
//   feed task   (core 0): I2S microphone → AFE
//   detect task (core 1): AFE → wake word → commands, until a command times out → back to the wake word
// Events go to the firmware through one callback, from the detect task.
// The phrases can change while it runs (an appliance added from the app): setCommands() hands over a new list,
// and the detect task loads it into MultiNet itself, between two commands.
#pragma once
#include <Arduino.h>
#include "ESP_I2S.h"
#include "esp_afe_sr_iface.h"
#include "esp_afe_sr_models.h"
#include "esp_afe_config.h"
#include "esp_mn_iface.h"
#include "esp_mn_models.h"
#include "esp_mn_speech_commands.h"
#include "esp_wn_iface.h"
#include "esp_wn_models.h"
#include "model_path.h"
extern "C" {
#include "flite_g2p.h"            // a C header without extern "C" of its own
}

// ---------------------------------------------------------------- tuning (change after trying it in the room)
#define VOICE_HIGH_PERF        true     // high-performance front end (more PSRAM and CPU, better in noise)
#define VOICE_WAKE_SENSITIVE   true     // true: DET_MODE_95 (wakes more easily); false: DET_MODE_90 (fewer false wakes)
// Noise suppression, AGC and output gain are left at Espressif's own settings for speech commands (printed at
// start-up): with VOICE_MIC_GAIN the level is right already, and more gain on top only adds noise.
#define VOICE_CMD_THRESHOLD    0.10f    // how sure it must be of a command, 0-1 (0: the model's default). The light
                                        // phrases sound alike ("turn on the ___ light"), which splits its confidence:
                                        // too high and none of them get through. Lower: more get through, more mix-ups.
#define VOICE_MIC_GAIN         16       // microphone gain: 1, 2, 4, 8, 16, 32 or 64. The INMP441 gives 24 bits; speech
                                        // sits ~40 dB under full scale, too quiet for the wake word without this.
                                        // Watch "[mic] loudest" on the serial monitor: normal talking should reach
                                        // roughly 20-60%. Hitting 100% often: lower it. Under 10%: raise it.
#define VOICE_COMMAND_TIMEOUT_MS 6000   // how long it listens for a command after "Hey Nova" (and after each command)
#define VOICE_LOG_MIC          true     // every 10 s, the loudest sound the microphone heard, on the serial monitor

struct VoiceCmd {
  int command_id;
  char str[64];
  const char* phonemes;   // MultiNet's alphabet, for phrases that aren't English (Luganda); nullptr: spelled from str
};

namespace voice {

enum Event { WAKE, COMMAND, TIMEOUT };
typedef void (*Callback)(Event ev, int command_id, const char* phrase);   // phrase: COMMAND only

static const esp_afe_sr_iface_t* afe = nullptr;
static esp_afe_sr_data_t* afeData = nullptr;
static const esp_mn_iface_t* mn = nullptr;
static model_iface_data_t* mnData = nullptr;
static I2SClass* mic = nullptr;
static Callback cb = nullptr;
static const VoiceCmd* cmds = nullptr;
static int cmdCount = 0;
static char wakeModel[32] = "", cmdModel[32] = "";
static const VoiceCmd* volatile nextCmds = nullptr;   // a new list waiting to be loaded
static volatile int nextCount = 0;
static volatile bool running = false;
static volatile int32_t peak = 0;        // the loudest sample since takePeak()
static volatile uint32_t wakes = 0;      // wake words heard since start-up
static volatile bool hearing = false;    // someone is talking while it waits for a command (the face listens hard)
static volatile uint32_t deadline = 0;   // millis() when it gives up waiting for a command (the face's countdown)
static int takePeak() { int p = peak; peak = 0; return p > 32767 ? 32767 : p; }

static const char* phraseFor(const char* recognised, int commandId) {   // our spelling of the phrase MultiNet heard
  for (int i = 0; i < cmdCount; i++) if (!strcasecmp(cmds[i].str, recognised)) return cmds[i].str;
  for (int i = 0; i < cmdCount; i++) if (cmds[i].command_id == commandId) return cmds[i].str;
  return recognised;
}

// load a list of phrases into MultiNet (MultiNet must not be detecting meanwhile); returns how many it took
static int loadCommands(const VoiceCmd* commands, int count) {
  esp_mn_commands_clear();
  int added = 0;
  for (int i = 0; i < count; i++) {
    char* own = commands[i].phonemes ? nullptr : flite_g2p(commands[i].str, 1);
    const char* ph = commands[i].phonemes ? commands[i].phonemes : own;
    if (!ph) { Serial.printf("[voice] can't spell \"%s\" for the recogniser, skipped\n", commands[i].str); continue; }
    if (esp_mn_commands_phoneme_add(commands[i].command_id, commands[i].str, ph) == ESP_OK) added++;
    free(own);
  }
  esp_mn_error_t* err = esp_mn_commands_update();
  if (err) for (int i = 0; i < err->num; i++) Serial.printf("[voice] command rejected: \"%s\"\n", err->phrases[i]->string);
  cmds = commands; cmdCount = count;
  return added;
}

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
    afe->feed(afeData, buf);
  }
}

static void detectTask(void*) {
  bool listening = false;
  int speechFrames = 0;                                 // speech heard since the wake word or the last command
  uint32_t speechAt = 0;                                // when the voice detector last heard speech
  for (;;) {
    afe_fetch_result_t* res = afe->fetch(afeData);
    if (!res || res->ret_value == ESP_FAIL) continue;

    if (!listening && nextCmds) {                       // new phrases, while nobody is mid-command
      int added = loadCommands(nextCmds, nextCount);
      nextCmds = nullptr;
      Serial.printf("[voice] %d phrases now\n", added);
    }

    if (!listening) {
      if (res->wakeup_state == WAKENET_DETECTED) {
        listening = true;
        wakes = wakes + 1;
        afe->disable_wakenet(afeData);
        mn->clean(mnData);
        speechFrames = 0;
        hearing = false; deadline = millis() + VOICE_COMMAND_TIMEOUT_MS;
        cb(WAKE, -1, nullptr);
      }
      continue;
    }

    if (res->vad_state == VAD_SPEECH) { speechFrames++; speechAt = millis(); }
    hearing = speechFrames > 0 && millis() - speechAt < 400;   // talking now (or a moment ago)
    esp_mn_state_t st = mn->detect(mnData, res->data);
    if (st == ESP_MN_STATE_DETECTED) {
      esp_mn_results_t* r = mn->get_results(mnData);
      if (r->num > 0) {
        Serial.printf("[voice] heard \"%s\" (p=%.2f", phraseFor(r->string, r->command_id[0]), r->prob[0]);
        for (int i = 1; i < r->num; i++) Serial.printf("; or \"%s\" %.2f", phraseFor("", r->command_id[i]), r->prob[i]);
        Serial.println(")");
        hearing = false; deadline = millis() + VOICE_COMMAND_TIMEOUT_MS;   // (fresh timeout below)
        cb(COMMAND, r->command_id[0], phraseFor(r->string, r->command_id[0]));
      }
      mn->clean(mnData);              // keep listening for a follow-up, with a fresh timeout
      speechFrames = 0;
    } else if (st == ESP_MN_STATE_TIMEOUT) {
      listening = false; hearing = false;
      mn->clean(mnData);
      afe->enable_wakenet(afeData);
      bool talked = speechFrames >= 12;  // ~0.4 s of speech: someone said something it doesn't know
      if (talked) Serial.println("[voice] heard someone, but not a command it knows");
      cb(TIMEOUT, talked ? 1 : 0, nullptr);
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

  // commands
  char* name = esp_srmodel_filter(models, ESP_MN_PREFIX, ESP_MN_ENGLISH);
  if (!name) { Serial.println("[voice] no English command model (mn7_en) in the model partition"); return false; }
  strlcpy(cmdModel, name, sizeof cmdModel);
  mn = esp_mn_handle_from_name(name);
  mnData = mn->create(name, VOICE_COMMAND_TIMEOUT_MS);
  if (!mnData) { Serial.println("[voice] MultiNet didn't start"); return false; }
  if (VOICE_CMD_THRESHOLD > 0) mn->set_det_threshold(mnData, VOICE_CMD_THRESHOLD);
  if (mn->get_samp_chunksize(mnData) != afe->get_fetch_chunksize(afeData)) {
    Serial.println("[voice] AFE and MultiNet chunk sizes differ"); return false;
  }
  esp_mn_commands_alloc(mn, mnData);
  int added = loadCommands(commands, count);

  Serial.printf("[voice] wake word model %s, commands %s with %d phrases (threshold %.2f), %s front end, mic gain x%d\n",
                wakeModel, cmdModel, added, VOICE_CMD_THRESHOLD, VOICE_HIGH_PERF ? "high-performance" : "low-cost", VOICE_MIC_GAIN);

  running = true;
  xTaskCreatePinnedToCore(feedTask, "voice feed", 4 * 1024, nullptr, 5, nullptr, 0);
  xTaskCreatePinnedToCore(detectTask, "voice detect", 8 * 1024, nullptr, 5, nullptr, 1);
  return true;
}

}  // namespace voice
