// HomeNode S3: the room node on the IEEE Group 1 PCB (ESP32-S3-WROOM-1-N8R8), with "Hey Nova" voice control.
// Change the outputs below to match your wiring.
#pragma once
#include <Arduino.h>

// ----------------------------------------------------------------- identity
#define NODE_NAME   "Living room"        // shown in the app
#define HOSTNAME    "homenode"           // http://homenode.local
#define FW_VERSION  "0.4.0-s3"
#define BOARD_NAME  "IEEE Group 1 PCB"
#define AP_SSID     "HomeNode-Setup"     // own network if the Wi-Fi can't be joined; the app is at http://192.168.4.1
#define WIFI_CONNECT_TIMEOUT_MS 15000

// ----------------------------------------------------------------- the PCB (same pins as voice_light)
#define PIN_I2S_SCK  38   // INMP441 SCK (J3 pin 5)
#define PIN_I2S_WS   40   // INMP441 WS  (J3 pin 4)
#define PIN_I2S_SD   42   // INMP441 SD  (J3 pin 3)
#define PIN_RELAY     8   // Q1 → relay K1, HIGH = on: the 230 V light
#define PIN_LED      21   // blue STATUS LED, HIGH = on
#define PIN_BUTTON    0   // BOOT button, LOW when pressed: toggles the living-room light

#define PWM_FREQ_HZ  5000
#define PWM_BITS     8

// ----------------------------------------------------------------- outputs
// Only GPIO 8 (the relay) is wired on the PCB. The others are free pads on the ESP32-S3 module: solder a
// wire to them for an LED (with a resistor) or a relay module. Never use 0, 3, 45, 46 (strapping),
// 19/20 (USB), 26-37 (flash and PSRAM), 38/40/42 (microphone) or 21 (status LED).
// Still free: 1, 2, 11, 12, 13, 14, 39, 41, 47, 48.
//
// activeLow: true for relay modules that switch on when their input is LOW (most cheap ones);
//            false for the PCB's relay, an LED to GND, or a MOSFET.
// say:       what you call it after "Hey Nova": "turn on the <say>", "turn off the <say>".
//            Words only, no digits; nullptr = not voice-controlled.
enum OutputKind : uint8_t { KIND_SWITCH, KIND_DIMMER };

struct Output {
  const char* id;     // the API's id; these are the ones the app draws in their room (docs/API.md)
  const char* name;   // shown in the app
  OutputKind  kind;
  uint8_t     pin;
  bool        activeLow;
  const char* room;   // living, dining, kitchen, garage, hall, bed1, bed2, bed3, bath
  const char* say;
  bool        on;     // state at boot
  uint8_t     level;  // 0-100, dimmers only
};

static Output OUTPUTS[] = {
  { "light",         "Ceiling light",     KIND_SWITCH, PIN_RELAY, false, "living",  "living room light", false, 0 },
  { "lamp",          "Surround lighting", KIND_DIMMER, 4,         false, "living",  "lamp",              false, 60 },
  { "fan",           "Fan",               KIND_SWITCH, 5,         false, "living",  "fan",               false, 0 },
  { "dining_light",  "Pendant",           KIND_SWITCH, 6,         false, "dining",  "dining room light", false, 0 },
  { "kitchen_light", "Island lights",     KIND_SWITCH, 7,         false, "kitchen", "kitchen light",     false, 0 },
  { "garage_light",  "Garage light",      KIND_SWITCH, 15,        false, "garage",  "garage light",      false, 0 },
  { "stair_lights",  "Step lights",       KIND_SWITCH, 16,        false, "hall",    "stair lights",      false, 0 },
  { "bed1_light",    "Bedside lamps",     KIND_SWITCH, 17,        false, "bed1",    "bedroom one light", false, 0 },
  { "bed2_light",    "Ceiling light",     KIND_SWITCH, 18,        false, "bed2",    "bedroom two light", false, 0 },
  { "bed3_light",    "Ceiling light",     KIND_SWITCH, 9,         false, "bed3",    "bedroom three light", false, 0 },
  { "bath_light",    "Bathroom light",    KIND_SWITCH, 10,        false, "bath",    "bathroom light",    false, 0 },
};
static const size_t OUTPUT_COUNT = sizeof(OUTPUTS) / sizeof(OUTPUTS[0]);
static const size_t BUTTON_OUTPUT = 0;   // the BOOT button toggles OUTPUTS[0], the PCB's relay

// ----------------------------------------------------------------- voice
#define WAKE_WORD "Hey Nova"             // set by CONFIG_SR_WN_WN10_HEYNOVA in sdkconfig.defaults
#define TELEMETRY_MS 2000
