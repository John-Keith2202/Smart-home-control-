// HomeNode — hardware and behaviour settings. Change these to match your wiring.
#pragma once
#include <Arduino.h>

// ----------------------------------------------------------------- identity
#define NODE_NAME      "Living room"   // shown as the room name in the app
#define HOSTNAME       "homenode"      // reachable as http://homenode.local (mDNS)
#define FW_VERSION     "0.3.0"

// ----------------------------------------------------------------- Wi-Fi
// Credentials live in secrets.h (copy secrets.example.h → secrets.h; never commit secrets.h).
#define WIFI_CONNECT_TIMEOUT_MS 15000  // after this, start our own access point instead
#define AP_SSID        "HomeNode-Setup" // fallback access point; the app is at http://192.168.4.1

// ----------------------------------------------------------------- sensor
// SENSOR_DHT22: a DHT22/AM2302 on DHT_PIN.  SENSOR_SIMULATED: fake readings, for a bare board.
#define SENSOR_SIMULATED 0
#define SENSOR_DHT22     1
#define SENSOR_TYPE      SENSOR_SIMULATED
#define DHT_PIN          4

#define COMFORT_MIN_C    20
#define COMFORT_MAX_C    26

// ----------------------------------------------------------------- outputs
// Most cheap relay boards switch ON when the input is pulled LOW.
#define RELAY_ACTIVE_LOW true
#define PWM_FREQ_HZ      5000
#define PWM_BITS         8             // duty 0–255

// ----------------------------------------------------------------- RGB LED (the app's background follows its colour)
// A 4-pin RGB LED, each colour leg through its own resistor (about 220 Ω) to the pins below, common leg to GND.
// It's the "rgb" output in the list further down: the app gets a colour picker for it, and while it's on, every
// phone's background takes its colour. GPIO 14 pulses at boot, so the blue leg may flash once on reset.
#define RGB_PIN_R        16
#define RGB_PIN_G        17
#define RGB_PIN_B        14
#define RGB_COMMON_ANODE false         // true for a common-anode LED (common leg to 3.3 V)
#define RGB_START_COLOR  0x35DFC5      // the colour it has at boot (the app's teal); 0xRRGGBB

enum OutputKind : uint8_t { KIND_SWITCH, KIND_DIMMER, KIND_RGB };

struct Output {
  const char* id;     // used in the API: /api/outputs/<id>
  const char* name;   // shown in the app
  OutputKind  kind;
  uint8_t     pin;
  bool        on;     // state at boot
  uint8_t     level;  // 0–100, dimmers and the RGB LED (its brightness)
  const char* room;   // where it is in the house: living, dining, kitchen, garage, hall, bed1, bed2, bed3, bath
                      // (left out, or a room the app doesn't know: living). The app puts it in that room's view.
  const char* by = "boot";      // who changed it last: boot | app | automation (set by the firmware)
  uint32_t    changedAt = 0;    // millis() of that change
  uint32_t    color = RGB_START_COLOR;   // 0xRRGGBB, the RGB LED only (its pins are RGB_PIN_R/G/B; "pin" is the red one)
};

// Add, remove or rename outputs here; the app builds its controls from this list.
// One node drives the whole house: the app shows each output in its room. These ids are the ones the
// app has a drawing for (docs/API.md, "room"); any other id still gets a control in its room.
// Pins: all safe for output on an ESP32 (no strapping, flash or input-only pins; 4 is the DHT22).
// 16, 17 and 14 are the RGB LED's (16 and 17 aren't on WROVER modules: move it to other pins there).
static Output OUTPUTS[] = {
  { "light",         "Ceiling light",     KIND_SWITCH, 26, false, 0,  "living" },
  { "lamp",          "Surround lighting", KIND_DIMMER, 25, false, 60, "living" },  // 12 V LED strip
  { "fan",           "Fan",               KIND_SWITCH, 27, false, 0,  "living" },
  { "dining_light",  "Pendant",           KIND_SWITCH, 33, false, 0,  "dining" },
  { "kitchen_light", "Island lights",     KIND_SWITCH, 13, false, 0,  "kitchen" },
  { "garage_light",  "Garage light",      KIND_SWITCH, 18, false, 0,  "garage" },
  { "stair_lights",  "Step lights",       KIND_SWITCH, 19, false, 0,  "hall" },
  { "bed1_light",    "Bedside lamps",     KIND_SWITCH, 21, false, 0,  "bed1" },
  { "bed2_light",    "Ceiling light",     KIND_SWITCH, 22, false, 0,  "bed2" },
  { "bed3_light",    "Ceiling light",     KIND_SWITCH, 23, false, 0,  "bed3" },
  { "bath_light",    "Bathroom light",    KIND_SWITCH, 32, false, 0,  "bath" },
  { "rgb",           "Mood light",        KIND_RGB,    RGB_PIN_R, false, 100, "living" },  // RGB LED, pins above
};
static const size_t OUTPUT_COUNT = sizeof(OUTPUTS) / sizeof(OUTPUTS[0]);

// ----------------------------------------------------------------- timing (keep in step with the app and the mock)
#define SENSOR_READ_MS      2000   // DHT22 can't be read faster than every 2 s
#define TELEMETRY_MS        2000   // push readings to connected apps
#define HISTORY_INTERVAL_S  30     // one stored sample every 30 s …
#define HISTORY_LEN         120    // … 120 of them = the last hour
