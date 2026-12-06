/*
  Voice Light Controller  -  IEEE Group 1
  ----------------------------------------
  Hardware : ESP32-S3-WROOM-1-N8R8 (8 MB flash, 8 MB octal PSRAM)
             INMP441 I2S MEMS microphone, SRD-05VDC relay, HLK-5M05 supply
  Board    : "the layout/voice_light.kicad_pcb"

  How to use
    1. Say the wake word  "Hi ESP"        -> blue STATUS LED turns on (listening)
    2. Say a command, e.g. "Turn on the light" / "Turn off the light"
    3. After ~6 s of silence the board goes back to waiting for "Hi ESP"
    The BOOT button toggles the lamp by hand at any time.

  Speech recognition runs fully on the ESP32-S3 (Espressif ESP-SR: WakeNet + MultiNet7),
  no internet connection is needed.
*/
#include <Arduino.h>
#include <Preferences.h>
#include "ESP_I2S.h"
#include "ESP_SR.h"

// ------------------------------------------------------------------ pins (must match the PCB)
static const int PIN_I2S_SCK = 38;   // INMP441 SCK  (J3 pin 5)
static const int PIN_I2S_WS = 40;    // INMP441 WS   (J3 pin 4)
static const int PIN_I2S_SD = 42;    // INMP441 SD   (J3 pin 3)
static const int PIN_RELAY = 8;      // Q1 gate -> relay K1, HIGH = lamp ON
static const int PIN_LED = 21;       // blue STATUS LED D4, HIGH = on
static const int PIN_BUTTON = 0;     // BOOT button SW2, LOW when pressed

// ------------------------------------------------------------------ options
static const bool RESTORE_LAST_STATE = false;  // true: lamp comes back in its last state after a power cut
static const uint32_t SAMPLE_RATE = 16000;     // ESP-SR needs 16 kHz, 16-bit mono audio

// ------------------------------------------------------------------ voice commands
enum { CMD_LIGHT_ON, CMD_LIGHT_OFF, CMD_TOGGLE };

// Several phrases can map to the same command. Keep them short and in English.
static const sr_cmd_t kCommands[] = {
  {CMD_LIGHT_ON, "Turn on the light"},  {CMD_LIGHT_ON, "Switch on the light"},  {CMD_LIGHT_ON, "Lights on"},
  {CMD_LIGHT_OFF, "Turn off the light"}, {CMD_LIGHT_OFF, "Switch off the light"}, {CMD_LIGHT_OFF, "Lights off"},
  {CMD_TOGGLE, "Toggle the light"},
};

I2SClass i2s;
Preferences prefs;

static volatile bool lampOn = false;
static volatile bool listening = false;      // between wake word and timeout
static volatile uint32_t ackUntil = 0;       // short LED flash after a recognised command
static bool srReady = false;

static void setLamp(bool on, const char *why) {
  lampOn = on;
  digitalWrite(PIN_RELAY, on ? HIGH : LOW);
  Serial.printf("[lamp] %s (%s)\n", on ? "ON" : "OFF", why);
  if (RESTORE_LAST_STATE) {
    prefs.putBool("on", on);
  }
}

// Called by the ESP-SR task
static void onSrEvent(sr_event_t event, int command_id, int phrase_id) {
  switch (event) {
    case SR_EVENT_WAKEWORD:
      Serial.println("[voice] wake word \"Hi ESP\" - listening for a command");
      listening = true;
      ESP_SR.setMode(SR_MODE_COMMAND);
      break;

    case SR_EVENT_WAKEWORD_CHANNEL:  // only used with multi-microphone setups
      ESP_SR.setMode(SR_MODE_COMMAND);
      break;

    case SR_EVENT_COMMAND:
      Serial.printf("[voice] command %d (\"%s\")\n", command_id,
                    (phrase_id >= 0 && phrase_id < (int)(sizeof(kCommands) / sizeof(sr_cmd_t)))
                      ? kCommands[phrase_id].str : "?");
      if (command_id == CMD_LIGHT_ON) {
        setLamp(true, "voice");
      } else if (command_id == CMD_LIGHT_OFF) {
        setLamp(false, "voice");
      } else if (command_id == CMD_TOGGLE) {
        setLamp(!lampOn, "voice");
      }
      ackUntil = millis() + 600;
      ESP_SR.setMode(SR_MODE_COMMAND);  // allow a follow-up command before the timeout
      break;

    case SR_EVENT_TIMEOUT:
      Serial.println("[voice] timeout - say \"Hi ESP\" again");
      listening = false;
      ESP_SR.setMode(SR_MODE_WAKEWORD);
      break;

    default:
      break;
  }
}

static void updateLed() {
  uint32_t now = millis();
  bool on;
  if (!srReady) {
    on = (now / 100) % 2;           // fast blink: speech engine not running (see Serial log)
  } else if ((int32_t)(ackUntil - now) > 0) {
    on = (now / 80) % 2;            // quick flicker: command accepted
  } else {
    on = listening;                 // steady on while waiting for a command
  }
  digitalWrite(PIN_LED, on ? HIGH : LOW);
}

static void pollButton() {
  static bool lastLevel = HIGH;
  static uint32_t changedAt = 0;
  static bool handled = false;
  bool level = digitalRead(PIN_BUTTON);
  uint32_t now = millis();
  if (level != lastLevel) {
    lastLevel = level;
    changedAt = now;
    handled = false;
  }
  if (!handled && level == LOW && now - changedAt > 40) {  // debounced press
    handled = true;
    setLamp(!lampOn, "button");
  }
}

void setup() {
  pinMode(PIN_RELAY, OUTPUT);
  digitalWrite(PIN_RELAY, LOW);
  pinMode(PIN_LED, OUTPUT);
  digitalWrite(PIN_LED, LOW);
  pinMode(PIN_BUTTON, INPUT_PULLUP);

  Serial.begin(115200);
  delay(500);
  Serial.println("\nVoice Light Controller - IEEE Group 1");

  if (RESTORE_LAST_STATE) {
    prefs.begin("light", false);
    setLamp(prefs.getBool("on", false), "restored");
  }

  // INMP441: 24-bit samples in 32-bit slots, L/R tied to GND -> left slot.
  // Read 32-bit frames and let the driver convert them to the 16-bit samples ESP-SR expects.
  i2s.setPins(PIN_I2S_SCK, PIN_I2S_WS, -1, PIN_I2S_SD);
  i2s.setTimeout(1000);
  if (!i2s.begin(I2S_MODE_STD, SAMPLE_RATE, I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_MONO, I2S_STD_SLOT_LEFT)) {
    Serial.println("[error] I2S init failed - check the INMP441 wiring");
    return;
  }
  i2s.configureRX(SAMPLE_RATE, I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_MONO, I2S_RX_TRANSFORM_32_TO_16);

  ESP_SR.onEvent(onSrEvent);
  srReady = ESP_SR.begin(i2s, kCommands, sizeof(kCommands) / sizeof(sr_cmd_t), SR_CHANNELS_MONO,
                         SR_MODE_WAKEWORD, "M");
  if (srReady) {
    Serial.println("Ready. Say \"Hi ESP\", then \"Turn on the light\".");
  } else {
    Serial.println("[error] speech engine failed to start.");
    Serial.println("        Was srmodels.bin flashed to 0x310000? See firmware/README.md");
  }
}

void loop() {
  pollButton();
  updateLed();
  delay(5);
}
