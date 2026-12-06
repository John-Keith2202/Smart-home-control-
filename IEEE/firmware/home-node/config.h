// HomeNode — hardware and behaviour settings. Change these to match your wiring.
#pragma once
#include <Arduino.h>

// ----------------------------------------------------------------- identity
#define NODE_NAME      "Living room"   // shown as the room name in the app
#define HOSTNAME       "homenode"      // reachable as http://homenode.local (mDNS)
#define FW_VERSION     "0.1.0"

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

enum OutputKind : uint8_t { KIND_SWITCH, KIND_DIMMER };

struct Output {
  const char* id;     // used in the API: /api/outputs/<id>
  const char* name;   // shown in the app
  OutputKind  kind;
  uint8_t     pin;
  bool        on;     // state at boot
  uint8_t     level;  // 0–100, dimmers only
};

// Add, remove or rename outputs here; the app builds its controls from this list.
static Output OUTPUTS[] = {
  { "light", "Ceiling light", KIND_SWITCH, 26, false, 0 },
  { "lamp",  "Desk lamp",     KIND_DIMMER, 25, false, 60 },
  { "fan",   "Fan",           KIND_SWITCH, 27, false, 0 },
};
static const size_t OUTPUT_COUNT = sizeof(OUTPUTS) / sizeof(OUTPUTS[0]);

// ----------------------------------------------------------------- timing (keep in step with the app and the mock)
#define SENSOR_READ_MS      2000   // DHT22 can't be read faster than every 2 s
#define TELEMETRY_MS        2000   // push readings to connected apps
#define HISTORY_INTERVAL_S  30     // one stored sample every 30 s …
#define HISTORY_LEN         120    // … 120 of them = the last hour
