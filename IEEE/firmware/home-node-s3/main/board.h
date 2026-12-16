// HomeNode S3: the room node on the IEEE Group 1 PCB (ESP32-S3-WROOM-1-N8R8), with "Hey Nova" voice control.
// Change the outputs below to match your wiring.
#pragma once
#include <Arduino.h>

// ----------------------------------------------------------------- identity
#define NODE_NAME   "Living room"        // shown in the app
#define HOSTNAME    "homenode"           // http://homenode.local
#define FW_VERSION  "0.5.0-s3"
#define BOARD_NAME  "IEEE Group 1 PCB"
#define AP_SSID     "HomeNode-Setup"     // own network if the Wi-Fi can't be joined; the app is at http://192.168.4.1
#define WIFI_CONNECT_TIMEOUT_MS 15000
#define WIFI_RETRY_MS 30000              // on its own network, it tries the Wi-Fi again this often

// ----------------------------------------------------------------- the PCB (same pins as voice_light)
#define PIN_I2S_SCK  38   // INMP441 SCK (J3 pin 5)
#define PIN_I2S_WS   40   // INMP441 WS  (J3 pin 4)
#define PIN_I2S_SD   42   // INMP441 SD  (J3 pin 3)
#define PIN_RELAY     8   // Q1 → relay K1, HIGH = on: the 230 V light
#define PIN_LED      21   // blue STATUS LED, HIGH = on
#define PIN_BUTTON    0   // BOOT button, LOW when pressed: toggles the living-room light

#define PWM_FREQ_HZ  5000
#define PWM_BITS     8

// Curtains ("Curtains" added from the app, on a free pin): a hobby servo (SG90, MG996R...) pulls them. Signal wire
// on the pin, power from a separate 5 V supply (not the 3.3 V pin: a servo's start-up current resets the board),
// all grounds together. Off = closed, on = open; it turns between the two pulse widths in CURTAIN_TRAVEL_MS, as long
// as the app's animation takes. A positional (0-180 degree) servo; swap the two pulses if it turns the wrong way.
#define CURTAIN_PULSE_CLOSED_US 500    // 0 degrees
#define CURTAIN_PULSE_OPEN_US   2500   // 180 degrees
#define CURTAIN_TRAVEL_MS       2400
#define CURTAIN_HOLD            false  // true: keep pulsing at rest (holds against a pull); false: let go (no buzz)

// ----------------------------------------------------------------- outputs
// Only GPIO 8 (the relay) is wired on the PCB. The others are free pads on the ESP32-S3 module: solder a
// wire to them for an LED (with a resistor) or a relay module. Never use 0, 3, 45, 46 (strapping),
// 19/20 (USB), 26-37 (flash and PSRAM), 38/40/42 (microphone) or 21 (status LED).
// The matrix, RGB LED and buzzer use 11-13, 1, 2, 14 and 47 (below); the nook under the stairs 39 and 48.
//
// activeLow: true for relay modules that switch on when their input is LOW (most cheap ones);
//            false for the PCB's relay, an LED to GND, or a MOSFET.
// say:       what you call it after "Hey Nova": "turn on the <say>", "turn off the <say>".
//            Words only, no digits; nullptr = not voice-controlled.
// The app can rename any of these, and add more appliances on the pins in ADDABLE_PINS (below); both are kept
// in flash. Appliances added from the app are voice-controlled by their name when it is words only.
enum OutputKind : uint8_t { KIND_SWITCH, KIND_DIMMER, KIND_RGB };
#define NOT_WIRED -1   // an output with no pin yet: it switches in the app, by voice and in automations only

struct OutputConfig {
  const char* id;     // the API's id; these are the ones the app draws in their room (docs/API.md)
  const char* name;   // shown in the app
  OutputKind  kind;
  int8_t      pin;    // the RGB LED: its red pin (all three are RGB_PIN_R/G/B below); NOT_WIRED: none yet
  bool        activeLow;   // the RGB LED: true for a common-anode LED
  const char* room;   // living, dining, kitchen, garage, hall, bed1, bed2, bed3, bath, outside (the front)
  const char* say;
  bool        on;     // state at boot
  uint8_t     level;  // 0-100, dimmers and the RGB LED (its brightness)
};

// ----------------------------------------------------------------- RGB LED (common cathode to GND, 220 Ω per leg)
// It's the "rgb" output below, the mood light: the app gets a colour picker for it, and while it's on every open
// app's background takes its colour. It also shows the voice: blue while listening, a green flash when a command
// is accepted (RGB_SHOWS_VOICE), then back to its colour.
#define RGB_PIN_R    1
#define RGB_PIN_G    2
#define RGB_PIN_B    14
#define RGB_COMMON_ANODE false           // true if the common leg goes to 3.3 V
#define RGB_START_COLOR  0x35DFC5        // its colour at boot (the app's teal), 0xRRGGBB
#define RGB_SHOWS_VOICE  true            // false: it only ever shows the colour the app picked

static const OutputConfig OUTPUTS_CONFIG[] = {
  { "light",         "Ceiling light",     KIND_SWITCH, PIN_RELAY, false, "living",  "living room light", false, 0 },
  { "lamp",          "Colour-tone light", KIND_SWITCH, 4,         false, "living",  "lamp",              false, 0 },   // TONE_OUTPUT
  { "fan",           "Fan",               KIND_SWITCH, 5,         false, "living",  "fan",               false, 0 },
  { "dining_light",  "Pendant",           KIND_SWITCH, 6,         false, "dining",  "dining room light", false, 0 },
  { "kitchen_light", "Island lights",     KIND_SWITCH, 7,         false, "kitchen", "kitchen light",     false, 0 },
  { "garage_light",  "Garage light",      KIND_SWITCH, 15,        false, "garage",  "garage light",      false, 0 },
  { "stair_lights",  "Step lights",       KIND_SWITCH, 16,        false, "hall",    "stair lights",      false, 0 },
  // the reading nook under the stairs (the hang-out zone): an LED strip along its top, washing the back wall
  // (PWM dimmer), and two brass reading lights over the seat
  { "nook_light",    "Nook LED strip",    KIND_DIMMER, NOT_WIRED,        false, "hall",    "nook light",        false, 70 },
  { "nook_lamps",    "Reading lights",    KIND_SWITCH, NOT_WIRED,        false, "hall",    "reading lights",    false, 0 },
  { "bed1_light",    "Bedside lamps",     KIND_SWITCH, 17,        false, "bed1",    "bedroom one light", false, 0 },
  { "bed2_light",    "Ceiling light",     KIND_SWITCH, 18,        false, "bed2",    "bedroom two light", false, 0 },
  { "bed3_light",    "Ceiling light",     KIND_SWITCH, 9,         false, "bed3",    "bedroom three light", false, 0 },
  { "bath_light",    "Bathroom light",    KIND_SWITCH, 10,        false, "bath",    "bathroom light",    false, 0 },
  { "rgb",           "Mood light",        KIND_RGB,    RGB_PIN_R, RGB_COMMON_ANODE, "living", "mood light", false, 100 },
  // the security lamp under the carport slab, over the cars. No pin is free: give it one (a relay module for a mains
  // floodlight) when you drop an output above you haven't wired
  { "carport_light", "Carport security lamp", KIND_SWITCH, NOT_WIRED, false, "outside", "carport lamp", false, 0 },
};
// A mains light with three colour tones (a "3-CCT" bulb) on a relay. It has no wire for the colour: it steps to its
// next tone each time its power goes off and back on within a few seconds (cool → warm → neutral → cool ...), and
// off for longer it starts again at cool. The board keeps the tone picked in the app, works out which tone the bulb
// is on, and flicks the relay off and on as often as it takes. Wall switch on (or the relay can't power it).
#define TONE_OUTPUT     "lamp"           // the output's id; nullptr: none
#define TONE_MEMORY_MS  6000             // the bulb remembers its tone while off this long; off longer: cool again
#define TONE_OFF_MS     700              // one step: off this long (well under TONE_MEMORY_MS) ...
#define TONE_SETTLE_MS  800              // ... then on at least this long before the next step (or it may miss one)

static const size_t CONFIG_COUNT = sizeof(OUTPUTS_CONFIG) / sizeof(OUTPUTS_CONFIG[0]);
static const size_t BUTTON_OUTPUT = 0;   // the BOOT button toggles the first output, the PCB's relay

// ----------------------------------------------------------------- appliances added from the app
// The pins the app may offer when someone adds an appliance; the ones an output above (or an added one) already
// uses aren't offered. Drop an output above that you haven't wired to free its pin. An appliance can also be
// added "not wired yet": it then switches in the app (and by voice, and in automations) only.
#define MAX_ADDED 12
static const uint8_t ADDABLE_PINS[] = { 4, 5, 6, 7, 9, 10, 15, 16, 17, 18 };   // 41: the DHT22, 39/48: the BH1750. Only free ones are offered

// ----------------------------------------------------------------- MAX7219 8x8 dot matrix (VCC 5 V, GND shared)
#define MATRIX_DIN   11
#define MATRIX_CLK   12
#define MATRIX_CS    13
#define MATRIX_MODULES 1                 // 4 for a 4-in-1 board
#define MATRIX_ROTATE  1                 // quarter turns clockwise, 0-3: change if "HEY NOVA" scrolls sideways at boot
#define MATRIX_FLIP    false             // true if the letters come out mirrored
#define MATRIX_REVERSE_CHAIN false       // several modules: true if the text runs in the wrong order across them
#define MATRIX_BRIGHTNESS      6         // 0-15, while it shows something
#define MATRIX_IDLE_BRIGHTNESS 1         // 0-15, the face at rest

// ----------------------------------------------------------------- party mode ("Hey Nova, start the party", or hold BOOT)
#define PARTY_MS       (5 * 60 * 1000UL) // it stops by itself after 5 minutes
#define PARTY_HOLD_MS  800               // hold BOOT this long to start or stop it (a short press switches the light)

// ----------------------------------------------------------------- active buzzer (through an NPN transistor; HIGH = sound)
#define BUZZER_PIN   47
#define BUZZER_ON    true                // false: silent

// Still free: none (41 is the DHT11). Drop an output above you haven't wired to free its pin for the app.

// ----------------------------------------------------------------- sensors (optional; see sensors.h for the wiring)
#define DHT_PIN          41              // DHT11/DHT22 data; -1: none. "Hey Nova, what's the temperature"
#define SENSOR_ROOM      "living"        // the room the DHT sits in (living, dining, kitchen, garage, hall, bed1-3, bath):
                                         // the app shows its temperature there
#define DHT_TYPE         11              // 11: DHT11 (blue, whole degrees), 22: DHT22 / AM2302 (white, 0.1 degree)
#define BH1750_SDA       39              // BH1750 light sensor (lux) on I2C; -1: none. Was the nook strip's pin
#define BH1750_SCL       48              // ... was the reading lights' pin (both are "not wired" now: app-only)
#define THEME_DARK_BELOW_LUX   30        // the app goes dark below this many lux in the room ...
#define THEME_LIGHT_ABOVE_LUX  80        // ... and light above this; in between it stays as it is
#define LIGHT_SENSOR_PIN -1              // an LDR on an ADC1 pin (1-10); -1: none, so "how bright is it" tells
                                         // the lighting level of the house

// ----------------------------------------------------------------- voice
// Which commands the board knows. Default: Luganda. A build can choose instead (CMakeLists.txt):
//   idf.py -B build-english -DVOICE=english build      (or luganda, or both)
#ifndef VOICE_LUGANDA
#define VOICE_LUGANDA  1               // the Luganda commands (IEEE/tools/luganda/phrases.txt → luganda.h)
#endif
#ifndef VOICE_ENGLISH
#define VOICE_ENGLISH  0               // the English ones ("turn on the kitchen light", party, questions...)
#endif
#define WAKE_WORD "Hey Nova"             // set by CONFIG_SR_WN_WN10_HEYNOVA in sdkconfig.defaults
#define TELEMETRY_MS 2000
