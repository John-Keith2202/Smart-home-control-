// HomeNode S3 - the room node on the IEEE Group 1 PCB (ESP32-S3), with on-chip "Hey Nova" voice control.
//
// Every room's lights are switched four ways, and all of them stay in sync in every open app:
//   1. the app      (WebSocket "set", or HTTP POST /api/outputs/<id>; protocol: IEEE/docs/API.md)
//   2. voice        "Hey Nova" ... "turn on the kitchen light"  (ESP-SR WakeNet10 + MultiNet7, no internet)
//   3. the button   BOOT toggles the living-room light (the PCB's relay)
//   4. automations  rules the apps add, run here (people_automations.h, shared with the other firmwares)
//
// The app can also rename any output, and add, configure and remove appliances (the "appliance" message): lights,
// RGB lamps, a robot vacuum, sockets... They are kept in flash, switch on free pins (or in the app only, until
// wired), and answer to their name by voice.
// The RGB LED is the "rgb" output, the mood light: its colour is every open app's background.
//
// Built with ESP-IDF 5.5 + Arduino as a component + esp-sr 2.6.2 (the Arduino IDE's esp-sr is too old for
// WakeNet10). See ../README.md in this folder.

#include <Arduino.h>
#include <Preferences.h>
#include <WiFi.h>
#include <ESPmDNS.h>
#include <AsyncTCP.h>
#include <ESPAsyncWebServer.h>
#include <ArduinoJson.h>
#include "ESP_I2S.h"
#include "board.h"
#include "matrix.h"         // MAX7219 8x8 dot matrix
#include "signals.h"        // RGB LED (the mood light) and buzzer
#include "voice.h"          // "Hey Nova" + commands, straight on esp-sr
#if __has_include("secrets.h")
#include "secrets.h"       // copy secrets.example.h → secrets.h, and fill in your Wi-Fi
#else
#warning "main/secrets.h is missing: built with secrets.example.h, so the board opens its own HomeNode-Setup network"
#include "secrets.example.h"
#endif
#include "app_bundle.h"    // node IEEE/tools/bundle-app.mjs IEEE/firmware/home-node-s3/main/app_bundle.h

static const uint32_t SAMPLE_RATE = 16000;   // ESP-SR wants 16 kHz, 16-bit mono

// ------------------------------------------------------------------ the outputs: board.h's, then the ones added from the app
static const size_t MAX_OUTPUTS = CONFIG_COUNT + MAX_ADDED;
static const char* const ROOM_IDS[] = {"living", "dining", "kitchen", "garage", "hall", "bed1", "bed2", "bed3", "bath"};
static const char* const FIXTURE_TYPES[] = {"pendant", "lamp", "strip", "rgblamp", "vacuum", "fan", "socket"};
static const uint32_t RGB_LAMP_COLOR = 0xFF4FA3;   // an RGB lamp added from the app starts pink, as in the app
static const uint8_t RGB_PINS[3] = {RGB_PIN_R, RGB_PIN_G, RGB_PIN_B};

enum By : uint8_t { BY_BOOT, BY_APP, BY_VOICE, BY_BUTTON, BY_AUTOMATION };
static const char* const BY_NAME[] = {"boot", "app", "voice", "button", "automation"};

struct Output {
  bool used, added, activeLow;
  bool mood;                   // the board's RGB LED (board.h's "rgb"): signals.h shows it
  OutputKind kind;
  int16_t pin;                 // -1: not wired yet (an added appliance); an RGB light: its red pin
  int16_t pins[3];             // an RGB light: red, green, blue (-1: not wired yet)
  bool on;
  uint8_t level;               // 0-100: dimmers and the RGB LED
  uint32_t color;              // 0xRRGGBB: the RGB LED
  uint8_t by;                  // who changed it last (By)
  uint32_t changedAt;
  char id[25], name[41], room[8];
  char say[41];                // "turn on the <say>"; "" = not voice-controlled
  char addedBy[49];            // added from the app: by whom
  char fixture[8];             // added and placed on the floor: one of FIXTURE_TYPES; "" if not
  float fx, fy;                // where on the floor, in the room's half-metre units
};
static Output outputs[MAX_OUTPUTS];   // slots: the first CONFIG_COUNT are board.h's; a removed one stays empty
static uint16_t applianceSeq = 0;     // ids for added fixtures: added1, added2, ...

// Who touches the outputs: ESP-SR (voice), AsyncTCP (app), loop() (button, automations, the display).
//   house:  the table itself (which outputs there are, their names, pins and rooms); taken before pa's lock,
//           and never held while calling into the WebSocket library
//   outMux: an output's on/level/colour and its pin, for a moment
// Telling the apps is queued and done from loop().
static SemaphoreHandle_t house;
struct HouseLock {
  HouseLock() { xSemaphoreTakeRecursive(house, portMAX_DELAY); }
  ~HouseLock() { xSemaphoreGiveRecursive(house); }
};
static portMUX_TYPE outMux = portMUX_INITIALIZER_UNLOCKED;

enum EventKind : uint8_t { EV_CHANGE, EV_STATE, EV_WAKE, EV_COMMAND, EV_TIMEOUT };
struct Event {
  EventKind kind;
  uint8_t by;
  int16_t output;   // EV_CHANGE: the output's slot
  int16_t cmd;      // EV_COMMAND: the command id
  bool on;
  uint16_t rule;    // EV_CHANGE by an automation
  char req[16];     // EV_CHANGE from the app's WebSocket: its request id
  char phrase[64];  // EV_COMMAND: what was heard
};
static QueueHandle_t events;

I2SClass i2s;
AsyncWebServer server(80);
AsyncWebSocket ws("/ws");

#include "../../home-node/people_automations.h"   // who's here, automations, the clock

static String nodeId;
static bool apMode = false, mdnsStarted = false, srReady = false;
static uint32_t wifiStartedAt = 0;
static Preferences saved;               // renames and added appliances
static bool saveDue = false;            // under the house lock

static void queueEvent(EventKind kind, uint8_t by = 0, int16_t output = -1, bool on = false, const char* req = nullptr,
                       uint16_t rule = 0, const char* phrase = nullptr, int16_t cmd = -1) {
  Event ev = {kind, by, output, cmd, on, rule, {0}, {0}};
  if (req) strlcpy(ev.req, req, sizeof ev.req);
  if (phrase) strlcpy(ev.phrase, phrase, sizeof ev.phrase);
  xQueueSend(events, &ev, 0);   // never block voice or network; a full queue drops the event
}

// ------------------------------------------------------------------ outputs → pins
static void writePin(const Output& o) {   // call with outMux held, or before the tasks start
  if (o.mood || o.pin < 0) return;           // signals.h shows the board's RGB LED; not wired yet
  uint32_t maxDuty = (1u << PWM_BITS) - 1;
  if (o.kind == KIND_SWITCH) {
    digitalWrite(o.pin, (o.on != o.activeLow) ? HIGH : LOW);
  } else if (o.kind == KIND_DIMMER) {
    uint32_t duty = o.on ? (uint32_t)o.level * maxDuty / 100 : 0;
    if (o.activeLow) duty = maxDuty - duty;
    ledcWrite(o.pin, duty);
  } else {                                   // an RGB lamp added from the app: its colour times its brightness
    for (int k = 0; k < 3; k++) {
      uint32_t c = (o.color >> (16 - 8 * k)) & 0xFF;
      uint32_t duty = o.on ? c * o.level / 100 * maxDuty / 255 : 0;
      if (o.activeLow) duty = maxDuty - duty;
      ledcWrite(o.pins[k], duty);
    }
  }
}

// make an output's pins ready; false when the PWM channels ran out (a dimmer needs one, an RGB lamp three)
static bool attachPins(const Output& o) {
  if (o.mood || o.pin < 0) return true;
  if (o.kind == KIND_SWITCH) { pinMode(o.pin, OUTPUT); return true; }
  if (o.kind == KIND_DIMMER) return ledcAttach(o.pin, PWM_FREQ_HZ, PWM_BITS);
  for (int k = 0; k < 3; k++) {
    if (ledcAttach(o.pins[k], PWM_FREQ_HZ, PWM_BITS)) continue;
    while (k--) ledcDetach(o.pins[k]);
    return false;
  }
  return true;
}
static void releasePins(const Output& o) {   // an output let go of its pins: drive them low (off)
  if (o.mood || o.pin < 0) return;
  int n = o.kind == KIND_RGB ? 3 : 1;
  for (int k = 0; k < n; k++) {
    int p = o.kind == KIND_RGB ? o.pins[k] : o.pin;
    if (o.kind != KIND_SWITCH) ledcDetach(p);
    pinMode(p, OUTPUT);
    digitalWrite(p, LOW);
  }
}
static const char* noChannel(OutputKind kind) {
  return kind == KIND_RGB ? "Not enough PWM channels are left for an RGB lamp (it needs three): remove a dimmer or another RGB lamp"
                          : "No PWM channel is left for another dimmer: make it on-and-off, or remove a dimmer";
}

static int findOutput(const char* id) {
  if (!id || !*id) return -1;
  for (size_t i = 0; i < MAX_OUTPUTS; i++) if (outputs[i].used && !strcmp(outputs[i].id, id)) return i;
  return -1;
}

static bool isLight(const Output& o) {   // what "all the lights" switches
  if (o.kind != KIND_SWITCH) return true;
  if (!strcmp(o.fixture, "fan") || !strcmp(o.fixture, "socket") || !strcmp(o.fixture, "vacuum")) return false;
  static const char* const NOT_LIGHTS[] = {"fan", "hood", "kettle", "garage_door"};
  for (const char* n : NOT_LIGHTS) if (!strcmp(o.id, n)) return false;
  size_t n = strlen(o.id);
  return !(n > 3 && !strcmp(o.id + n - 3, "_ac"));
}

static bool parseColor(const char* s, uint32_t& out) {   // "#rrggbb"
  if (!s || strlen(s) != 7 || s[0] != '#') return false;
  for (int k = 1; k < 7; k++) if (!isxdigit((unsigned char)s[k])) return false;
  out = strtoul(s + 1, nullptr, 16);
  return true;
}
static void colorHex(uint32_t c, char out[8]) { snprintf(out, 8, "#%06lx", (unsigned long)(c & 0xFFFFFF)); }

// The one way any output changes. -1 = keep. Same rules as the home-node firmware and the mock: a level without
// "on" switches on above 0; "on" keeps the last level, or 100 if that was 0; a colour without "on" or a level
// switches the RGB LED on.
static void setOutput(int i, int on, int level, int32_t color, uint8_t by, const char* req = nullptr, uint16_t rule = 0) {
  Output& o = outputs[i];
  portENTER_CRITICAL(&outMux);
  if (!o.used) { portEXIT_CRITICAL(&outMux); return; }   // removed meanwhile
  if (level >= 0) { o.level = level; if (on < 0) o.on = level > 0; }
  if (color >= 0) { o.color = color; if (on < 0 && level < 0) o.on = true; }
  if (on >= 0) o.on = on;
  if (o.kind != KIND_SWITCH && o.on && o.level == 0) o.level = 100;
  o.by = by;
  o.changedAt = millis();
  bool now = o.on;
  writePin(o);
  portEXIT_CRITICAL(&outMux);
  queueEvent(EV_CHANGE, by, i, now, req, rule);
}

// the app's {"on":…,"level":…,"color":…}: nullptr when done, or why not. Call with the house lock held.
static const char* applyCommand(int i, JsonVariantConst cmd, const char* req) {
  const Output& o = outputs[i];
  bool hasOn = cmd["on"].is<bool>();
  bool hasLevel = !cmd["level"].isNull();
  bool hasColor = !cmd["color"].isNull();
  if (!hasOn && !hasLevel && !hasColor) return "send \"on\", \"level\" or \"color\"";
  int level = -1;
  int32_t color = -1;
  if (hasLevel) {
    if (o.kind == KIND_SWITCH) return "this output is not a dimmer";
    if (!cmd["level"].is<float>()) return "level must be 0-100";
    float l = cmd["level"].as<float>();
    if (l < 0 || l > 100) return "level must be 0-100";
    level = (int)lroundf(l);
  }
  if (hasColor) {
    uint32_t c;
    if (o.kind != KIND_RGB) return "this output has no colour";
    if (!parseColor(cmd["color"].as<const char*>(), c)) return "color must be \"#rrggbb\"";
    color = c;
  }
  setOutput(i, hasOn ? cmd["on"].as<bool>() : -1, level, color, BY_APP, req);
  return nullptr;
}

// ------------------------------------------------------------------ automations: what this board offers them
static bool autoHasTemperature() { return false; }   // no sensor on this PCB
static float autoTemperature() { return NAN; }
static const char* autoOutputName(const char* id) { int i = findOutput(id); return i < 0 ? nullptr : outputs[i].name; }
static void autoSwitch(const char* output, bool on, uint16_t rule) {
  int i = findOutput(output);
  if (i >= 0) setOutput(i, on, -1, -1, BY_AUTOMATION, nullptr, rule);
}

// ------------------------------------------------------------------ voice commands, built from the outputs' "say"
// command id: 2*slot = turn that output on, 2*slot+1 = off; then everything on/off. A slot keeps its id while it
// exists, so a command heard while the list is being changed still switches the right thing.
static const int CMD_ALL_ON = 2 * MAX_OUTPUTS, CMD_ALL_OFF = CMD_ALL_ON + 1;
static const int MAX_CMDS = 2 * MAX_OUTPUTS + 4;
static VoiceCmd cmdBuf[2][MAX_CMDS];    // two lists: the app shows the live one while the other is rebuilt
static int cmdCount[2] = {0, 0};
static uint8_t cmdLive = 0;
static bool cmdsDue = false;            // under the house lock: the outputs changed, so the phrases may have

// "Desk lamp" → "desk lamp"; "" when the name isn't words only (MultiNet needs words it can spell)
static void sayFromName(const char* name, char* out, size_t n) {
  size_t j = 0;
  bool space = false;
  for (const char* p = name; *p; p++) {
    char c = *p;
    if (c == ' ' || c == '-') { space = j > 0; continue; }
    if (!isalpha((unsigned char)c) || (c & 0x80)) { out[0] = 0; return; }
    if (space) { if (j + 1 >= n) break; out[j++] = ' '; space = false; }
    if (j + 1 >= n) break;
    out[j++] = tolower(c);
  }
  out[j] = 0;
}

static int buildCommands(VoiceCmd* list) {   // with the house lock held
  int n = 0;
  auto add = [&](int id, const char* text) {
    if (n >= MAX_CMDS) return;
    for (int k = 0; k < n; k++) if (!strcmp(list[k].str, text)) return;   // two outputs, one name: the first has it
    list[n].command_id = id;
    strlcpy(list[n].str, text, sizeof list[n].str);
    n++;
  };
  char text[64];
  for (size_t i = 0; i < MAX_OUTPUTS; i++) {
    if (!outputs[i].used || !outputs[i].say[0]) continue;
    snprintf(text, sizeof text, "turn on the %s", outputs[i].say);  add(2 * i, text);
    snprintf(text, sizeof text, "turn off the %s", outputs[i].say); add(2 * i + 1, text);
  }
  // the short forms the voice light understood, for the PCB's own light
  add(2 * BUTTON_OUTPUT, "turn on the light");
  add(2 * BUTTON_OUTPUT + 1, "turn off the light");
  add(CMD_ALL_ON, "turn on all the lights");
  add(CMD_ALL_OFF, "turn off all the lights");
  return n;
}

// from loop(): after the outputs changed, hand the voice a new list (once it has loaded the last one)
static void refreshCommands() {
  if (voice::pending()) return;
  HouseLock l;
  if (!cmdsDue) return;
  cmdsDue = false;
  uint8_t next = cmdLive ^ 1;
  cmdCount[next] = buildCommands(cmdBuf[next]);
  cmdLive = next;
  voice::setCommands(cmdBuf[next], cmdCount[next]);
}

static const char* commandDoes(int id) { return (id == CMD_ALL_ON || (id < CMD_ALL_ON && id % 2 == 0)) ? "on" : "off"; }

static volatile bool listening = false;
static volatile uint32_t ackUntil = 0, heard = 0, lastHeardAt = 0;
static char lastPhrase[64] = "";        // under outMux

static void runCommand(int id) {
  HouseLock l;
  if (id == CMD_ALL_ON || id == CMD_ALL_OFF) {
    for (size_t i = 0; i < MAX_OUTPUTS; i++)
      if (outputs[i].used && isLight(outputs[i])) setOutput(i, id == CMD_ALL_ON, -1, -1, BY_VOICE);   // lights, not the fan
  } else if (id >= 0 && id < CMD_ALL_ON) {
    setOutput(id / 2, id % 2 == 0, -1, -1, BY_VOICE);
  }
}

static void onVoice(voice::Event event, int command_id, const char* phrase) {   // in the voice detect task
  switch (event) {
    case voice::WAKE:
      listening = true;
      queueEvent(EV_WAKE);
      break;
    case voice::COMMAND:
      heard = heard + 1;
      portENTER_CRITICAL(&outMux);
      strlcpy(lastPhrase, phrase ? phrase : "", sizeof lastPhrase);
      portEXIT_CRITICAL(&outMux);
      lastHeardAt = millis();
      queueEvent(EV_COMMAND, BY_VOICE, -1, false, nullptr, 0, phrase, command_id);
      runCommand(command_id);
      ackUntil = millis() + 600;
      break;
    case voice::TIMEOUT:
      listening = false;
      queueEvent(EV_TIMEOUT);
      break;
  }
}

// ------------------------------------------------------------------ appliances: added, configured and removed from the app
static bool validRoom(const char* r) {
  for (const char* x : ROOM_IDS) if (!strcmp(x, r)) return true;
  return false;
}
static bool pinFree(int pin, int except = -1) {   // one of ADDABLE_PINS that no output (but `except`) uses
  bool addable = false;
  for (uint8_t p : ADDABLE_PINS) if (p == pin) addable = true;
  if (!addable) return false;
  for (size_t i = 0; i < MAX_OUTPUTS; i++) {
    const Output& o = outputs[i];
    if (!o.used || (int)i == except) continue;
    if (o.pin == pin) return false;
    if (o.kind == KIND_RGB) for (int16_t p : o.pins) if (p == pin) return false;
  }
  return true;
}
static bool readPlace(JsonVariantConst f, float& x, float& y) {   // fixture {x, y}: 0-30, to 0.1
  if (!f["x"].is<float>() || !f["y"].is<float>()) return false;
  x = f["x"].as<float>(); y = f["y"].as<float>();
  if (!(x >= 0 && x <= 30 && y >= 0 && y <= 30)) return false;
  x = roundf(x * 10) / 10; y = roundf(y * 10) / 10;
  return true;
}
static bool validId(const char* id) {   // ^[a-z][a-z0-9_]{1,14}$ (the mock takes 24; automations here keep 15)
  size_t n = strlen(id);
  if (n < 2 || n > 15 || !islower((unsigned char)id[0])) return false;
  for (size_t k = 1; k < n; k++) if (!islower((unsigned char)id[k]) && !isdigit((unsigned char)id[k]) && id[k] != '_') return false;
  return true;
}

// an RGB lamp's "pins": [red, green, blue], three different free ones; or null: not wired yet
static String readPins(JsonVariantConst v, int except, int16_t out[3]) {
  out[0] = out[1] = out[2] = -1;
  if (v.isNull()) return "";
  JsonArrayConst a = v.as<JsonArrayConst>();
  if (a.size() != 3) return "an RGB lamp needs three different ports: red, green and blue";
  for (int k = 0; k < 3; k++) {
    if (!a[k].is<int>()) return "an RGB lamp needs three different ports: red, green and blue";
    out[k] = a[k].as<int>();
  }
  if (out[0] == out[1] || out[1] == out[2] || out[0] == out[2]) return "an RGB lamp needs three different ports: red, green and blue";
  for (int k = 0; k < 3; k++) if (!pinFree(out[k], except)) return "one of those ports isn't free any more";
  return "";
}

// Each returns "" when done, or why not. With the house lock held.
static String addAppliance(JsonVariantConst a, const char* by, String& newId, String& name) {
  int added = 0, slot = -1;
  for (size_t i = CONFIG_COUNT; i < MAX_OUTPUTS; i++) {
    if (outputs[i].used) added++;
    else if (slot < 0) slot = i;
  }
  if (added >= MAX_ADDED || slot < 0) return String("The node holds ") + MAX_ADDED + " added appliances; remove one first";
  Output o{};
  const char* room = a["room"] | "";
  if (!validRoom(room)) return String("no room \"") + room + "\"";
  strlcpy(o.room, room, sizeof o.room);
  const char* kind = a["kind"] | "switch";
  if (!strcmp(kind, "switch")) o.kind = KIND_SWITCH;
  else if (!strcmp(kind, "dimmer")) o.kind = KIND_DIMMER;
  else if (!strcmp(kind, "rgb")) o.kind = KIND_RGB;
  else return "kind must be \"switch\", \"dimmer\" or \"rgb\"";
  bool rgbLamp = !strcmp(a["fixture"]["type"] | "", "rgblamp");
  if ((o.kind == KIND_RGB) != rgbLamp) return o.kind == KIND_RGB ? "only an RGB lamp has a colour" : "an RGB lamp is kind \"rgb\"";
  o.pin = -1;
  o.pins[0] = o.pins[1] = o.pins[2] = -1;
  if (o.kind == KIND_RGB) {
    String err = readPins(a["pins"], -1, o.pins);
    if (!err.isEmpty()) return err;
    o.pin = o.pins[0];
  } else if (!a["pin"].isNull()) {
    int pin = a["pin"].is<int>() ? a["pin"].as<int>() : -1;
    if (!pinFree(pin)) return "that port isn't free any more";
    o.pin = pin;
  }
  if (!a["fixture"].isNull()) {
    JsonVariantConst f = a["fixture"];
    const char* type = f["type"] | "";
    bool known = false;
    for (const char* t : FIXTURE_TYPES) if (!strcmp(t, type)) known = true;
    if (!known) return String("unknown fixture \"") + type + "\"";
    if (!readPlace(f, o.fx, o.fy)) return "say where it goes: x and y in the room";
    strlcpy(o.fixture, type, sizeof o.fixture);   // its id comes last, once nothing can fail
  } else {
    const char* id = a["id"] | "";
    if (!validId(id)) return "give the id of one of the room's fittings, or a fixture";
    if (findOutput(id) >= 0) return String("\"") + id + "\" is already connected";
    strlcpy(o.id, id, sizeof o.id);
  }
  pa::copyClean(o.name, sizeof o.name, a["name"] | "");
  if (!o.name[0]) return "give it a name";
  if (!attachPins(o)) return noChannel(o.kind);
  if (o.fixture[0]) do snprintf(o.id, sizeof o.id, "added%u", (unsigned)++applianceSeq); while (findOutput(o.id) >= 0);
  o.used = true;
  o.added = true;
  o.level = o.kind == KIND_SWITCH ? 0 : 100;
  o.color = RGB_LAMP_COLOR;
  o.by = BY_APP;
  o.changedAt = millis();
  strlcpy(o.addedBy, by, sizeof o.addedBy);
  sayFromName(o.name, o.say, sizeof o.say);
  portENTER_CRITICAL(&outMux);
  outputs[slot] = o;
  writePin(outputs[slot]);
  portEXIT_CRITICAL(&outMux);
  Serial.printf("[appliance] added by %s: %s in %s, %s\n", by, o.name, o.room, o.pin < 0 ? "not wired yet" : (String("GPIO ") + o.pin).c_str());
  newId = o.id;
  name = o.name;
  return "";
}

static String removeAppliance(const char* id, const char* by, String& name) {
  int i = findOutput(id);
  if (i < 0) return String("no output \"") + id + "\"";
  Output& o = outputs[i];
  if (!o.added) return String("\"") + o.name + "\" is set in the node's board.h, not added from the app";
  name = o.name;
  Output old = o;
  portENTER_CRITICAL(&outMux);
  o.used = false;
  portEXIT_CRITICAL(&outMux);
  releasePins(old);
  pa::removeRulesFor(old.id);
  Serial.printf("[appliance] removed by %s: %s\n", by, name.c_str());
  return "";
}

static String updateAppliance(const char* id, JsonVariantConst a, const char* by, String& name) {
  int i = findOutput(id);
  if (i < 0) return String("no output \"") + id + "\"";
  Output& o = outputs[i];
  auto only = [&](const char* what) {
    return String("\"") + o.name + "\" is set in the node's board.h: only its name can change from the app (not its " + what + ")";
  };
  // check everything before changing anything
  char newName[sizeof o.name];
  strlcpy(newName, o.name, sizeof newName);
  if (!a["name"].isNull()) {
    pa::copyClean(newName, sizeof newName, a["name"] | "");
    if (!newName[0]) return "give it a name";
  }
  OutputKind kind = o.kind;
  if (!a["kind"].isNull()) {
    const char* k = a["kind"] | "";
    OutputKind want = !strcmp(k, "dimmer") ? KIND_DIMMER : !strcmp(k, "switch") ? KIND_SWITCH : !strcmp(k, "rgb") ? KIND_RGB : (OutputKind)255;
    if (want != o.kind) {
      if (!o.added) return only("control");
      if (o.kind == KIND_RGB || want == KIND_RGB) return "an RGB lamp stays a colour light";
      if (want != KIND_SWITCH && want != KIND_DIMMER) return "kind must be \"switch\" or \"dimmer\"";
      kind = want;
    }
  }
  int pin = o.pin;
  int16_t pins[3] = {o.pins[0], o.pins[1], o.pins[2]};
  if (o.kind == KIND_RGB) {
    if (!a["pins"].isUnbound()) {                    // present: three pins, or null for "not wired yet"
      if (!o.added) return only("wiring");
      String err = readPins(a["pins"], i, pins);
      if (!err.isEmpty()) return err;
      pin = pins[0];
    }
  } else if (!a["pin"].isUnbound()) {                // present: a pin, or null for "not wired yet"
    int want = a["pin"].isNull() ? -1 : a["pin"].is<int>() ? a["pin"].as<int>() : -2;
    if (want != o.pin) {
      if (!o.added) return only("wiring");
      if (want != -1 && !pinFree(want, i)) return "that port isn't free any more";
      pin = want;
    }
  }
  char room[sizeof o.room];
  strlcpy(room, o.room, sizeof room);
  const char* wantRoom = a["room"] | o.room;
  if (strcmp(wantRoom, o.room)) {
    if (!o.added) return only("room");
    if (!o.fixture[0]) return String("\"") + o.name + "\" is one of " + o.room + "'s own fittings, so it stays in that room";
    if (!validRoom(wantRoom)) return String("no room \"") + wantRoom + "\"";
    if (a["fixture"].isNull()) return "say where it goes in the new room: fixture x and y";
    strlcpy(room, wantRoom, sizeof room);
  }
  float fx = o.fx, fy = o.fy;
  if (!a["fixture"].isNull()) {
    if (!o.fixture[0]) return String("\"") + o.name + "\" isn't placed on the floor, so it can't move";
    if (!readPlace(a["fixture"], fx, fy)) return "say where it goes: x and y in the room";
  }

  // the wiring first: it's the one thing that can still fail
  if (pin != o.pin || kind != o.kind || memcmp(pins, o.pins, sizeof pins)) {
    Output old = o, next = o;
    next.kind = kind; next.pin = pin; memcpy(next.pins, pins, sizeof pins);
    portENTER_CRITICAL(&outMux);
    o.pin = -1;                                      // nothing writes to the pins meanwhile
    portEXIT_CRITICAL(&outMux);
    releasePins(old);
    if (!attachPins(next)) {
      attachPins(old);
      portENTER_CRITICAL(&outMux);
      o.pin = old.pin;
      writePin(o);
      portEXIT_CRITICAL(&outMux);
      return noChannel(kind);
    }
  }
  bool renamed = strcmp(newName, o.name) != 0;
  portENTER_CRITICAL(&outMux);
  strlcpy(o.name, newName, sizeof o.name);
  strlcpy(o.room, room, sizeof o.room);
  o.fx = fx; o.fy = fy;
  o.kind = kind;
  o.pin = pin;
  memcpy(o.pins, pins, sizeof pins);
  if (kind == KIND_DIMMER && o.level == 0) o.level = 100;
  if (kind == KIND_SWITCH) o.level = 0;
  writePin(o);
  portEXIT_CRITICAL(&outMux);
  if (o.added && renamed) sayFromName(o.name, o.say, sizeof o.say);   // board.h's outputs keep their phrase
  Serial.printf("[appliance] changed by %s: %s\n", by, o.name);
  name = o.name;
  return "";
}

// the "appliance" message (AsyncTCP task)
static void handleAppliance(AsyncWebSocketClient* client, JsonVariantConst m, JsonObject ack) {
  const char* op = m["op"] | "";
  char by[49];
  pa::nameOf(client->id(), by, sizeof by);
  String err, id, name;
  HouseLock l;
  if (!strcmp(op, "add")) err = addAppliance(m["appliance"], by, id, name);
  else if (!strcmp(op, "remove")) err = removeAppliance(m["id"] | "", by, name);
  else if (!strcmp(op, "update")) err = updateAppliance(m["id"] | "", m["appliance"], by, name);
  else err = String("unknown op \"") + op + "\"";
  ack["ok"] = err.isEmpty();
  if (!err.isEmpty()) { ack["error"] = err; return; }
  if (id.length()) ack["id"] = id;
  pa::recordAppliance(client->id(), op, name.c_str());
  cmdsDue = true;
  saveDue = true;
  queueEvent(EV_STATE);
}

// ------------------------------------------------------------------ flash: renames and added appliances
static void saveOutputs() {   // with the house lock held
  JsonDocument doc;
  JsonObject names = doc["names"].to<JsonObject>();
  for (size_t i = 0; i < CONFIG_COUNT; i++)
    if (strcmp(outputs[i].name, OUTPUTS_CONFIG[i].name)) names[outputs[i].id] = outputs[i].name;
  JsonArray added = doc["added"].to<JsonArray>();
  for (size_t i = CONFIG_COUNT; i < MAX_OUTPUTS; i++) {
    const Output& o = outputs[i];
    if (!o.used) continue;
    JsonObject j = added.add<JsonObject>();
    j["i"] = o.id; j["n"] = o.name; j["k"] = o.kind == KIND_DIMMER ? "dimmer" : o.kind == KIND_RGB ? "rgb" : "switch";
    j["p"] = o.pin; j["r"] = o.room; j["b"] = o.addedBy;
    if (o.kind == KIND_RGB && o.pin >= 0) { JsonArray ps = j["ps"].to<JsonArray>(); for (int16_t p : o.pins) ps.add(p); }
    if (o.fixture[0]) { j["f"] = o.fixture; j["x"] = o.fx; j["y"] = o.fy; }
  }
  doc["seq"] = applianceSeq;
  String s;
  serializeJson(doc, s);
  saved.putString("house", s);
}

static void loadOutputs() {   // in setup(), after board.h's outputs are in place
  saved.begin("outputs", false);
  JsonDocument doc;
  if (deserializeJson(doc, saved.getString("house", "{}"))) return;
  applianceSeq = doc["seq"] | 0;
  for (JsonPairConst kv : doc["names"].as<JsonObjectConst>()) {
    int i = findOutput(kv.key().c_str());
    const char* name = kv.value().as<const char*>();
    if (i >= 0 && i < (int)CONFIG_COUNT && name && *name) strlcpy(outputs[i].name, name, sizeof outputs[i].name);
  }
  size_t slot = CONFIG_COUNT;
  for (JsonObjectConst j : doc["added"].as<JsonArrayConst>()) {
    if (slot >= MAX_OUTPUTS) break;
    const char* id = j["i"] | "";
    if (!validId(id) || findOutput(id) >= 0) continue;   // board.h has an output by that id now
    Output o{};
    strlcpy(o.id, id, sizeof o.id);
    strlcpy(o.name, j["n"] | id, sizeof o.name);
    strlcpy(o.room, validRoom(j["r"] | "") ? (j["r"] | "") : "living", sizeof o.room);
    strlcpy(o.addedBy, j["b"] | "Someone", sizeof o.addedBy);
    const char* k = j["k"] | "switch";
    o.kind = !strcmp(k, "dimmer") ? KIND_DIMMER : !strcmp(k, "rgb") ? KIND_RGB : KIND_SWITCH;
    o.pins[0] = o.pins[1] = o.pins[2] = -1;
    if (o.kind == KIND_RGB) {
      if (!readPins(j["ps"], -1, o.pins).isEmpty()) o.pins[0] = o.pins[1] = o.pins[2] = -1;   // board.h took one
      o.pin = o.pins[0];
    } else {
      o.pin = j["p"] | -1;
      if (o.pin >= 0 && !pinFree(o.pin)) o.pin = -1;                                          // board.h took it
    }
    if (o.pin < 0 && !j["p"].isNull() && (j["p"] | -1) >= 0) Serial.printf("[appliance] %s: its pin isn't free any more, so it's not wired\n", o.name);
    if (j["f"].is<const char*>()) { strlcpy(o.fixture, j["f"].as<const char*>(), sizeof o.fixture); o.fx = j["x"] | 0.0f; o.fy = j["y"] | 0.0f; }
    if (!attachPins(o)) { o.pin = -1; o.pins[0] = o.pins[1] = o.pins[2] = -1; }
    o.used = true; o.added = true;
    o.level = o.kind == KIND_SWITCH ? 0 : 100;
    o.color = RGB_LAMP_COLOR;
    sayFromName(o.name, o.say, sizeof o.say);
    outputs[slot] = o;
    writePin(outputs[slot]);
    slot++;
  }
  if (slot > CONFIG_COUNT) Serial.printf("[appliance] %u added from the app\n", (unsigned)(slot - CONFIG_COUNT));
}

// ------------------------------------------------------------------ JSON for the app (docs/API.md)
static uint32_t agoS(uint32_t then) { return (millis() - then) / 1000; }

static void writeOutput(JsonObject j, int i) {   // with the house lock held
  const Output& o = outputs[i];
  j["id"] = o.id;
  j["name"] = o.name;
  j["kind"] = o.kind == KIND_DIMMER ? "dimmer" : o.kind == KIND_RGB ? "rgb" : "switch";
  if (o.pin >= 0) j["pin"] = o.pin; else j["pin"] = nullptr;
  if (o.kind == KIND_RGB && o.pin >= 0) {
    JsonArray pins = j["pins"].to<JsonArray>();
    for (int16_t p : o.pins) pins.add(p);
  }
  j["room"] = o.room;
  j["on"] = o.on;
  if (o.kind != KIND_SWITCH) j["level"] = o.level;
  if (o.kind == KIND_RGB) { char hex[8]; colorHex(o.color, hex); j["color"] = hex; }
  j["by"] = BY_NAME[o.by];
  j["changed_ago_s"] = agoS(o.changedAt);
  if (o.added) { j["added"] = true; j["added_by"] = o.addedBy; }
  if (o.fixture[0]) {
    JsonObject f = j["fixture"].to<JsonObject>();
    f["type"] = o.fixture; f["x"] = o.fx; f["y"] = o.fy;
  }
}

static void writeState(JsonObject st) {
  HouseLock l;
  st["proto"] = 1;
  JsonObject n = st["node"].to<JsonObject>();
  n["id"] = nodeId;
  n["name"] = NODE_NAME;
  n["fw"] = FW_VERSION;
  n["board"] = BOARD_NAME;
  n["ip"] = apMode ? WiFi.softAPIP().toString() : WiFi.localIP().toString();
  if (apMode) n["rssi"] = nullptr; else n["rssi"] = WiFi.RSSI();
  n["uptime_s"] = millis() / 1000;
  n["heap_free"] = ESP.getFreeHeap();
  n["sensor"] = "none";
  JsonArray outs = st["outputs"].to<JsonArray>();
  for (size_t i = 0; i < MAX_OUTPUTS; i++) if (outputs[i].used) writeOutput(outs.add<JsonObject>(), i);
  st["features"].to<JsonArray>().add("appliances");
  JsonArray free = st["free_pins"].to<JsonArray>();
  for (uint8_t p : ADDABLE_PINS) if (pinFree(p)) free.add(p);

  JsonObject v = st["voice"].to<JsonObject>();
  v["ready"] = srReady;
  v["wake_word"] = WAKE_WORD;
  v["listening"] = (bool)listening;
  v["heard"] = (uint32_t)heard;
  char last[sizeof lastPhrase];
  portENTER_CRITICAL(&outMux);
  strlcpy(last, lastPhrase, sizeof last);
  portEXIT_CRITICAL(&outMux);
  if (last[0]) {
    JsonObject lj = v["last"].to<JsonObject>();
    lj["phrase"] = last;
    lj["ago_s"] = agoS(lastHeardAt);
  } else {
    v["last"] = nullptr;
  }
  JsonArray phrases = v["phrases"].to<JsonArray>();
  const VoiceCmd* cmds = cmdBuf[cmdLive];
  for (int i = 0; i < cmdCount[cmdLive]; i++) {
    JsonObject p = phrases.add<JsonObject>();
    p["phrase"] = cmds[i].str;
    p["does"] = commandDoes(cmds[i].command_id);
  }
  pa::writeState(st);
}

static String stateJson() {
  JsonDocument doc;
  writeState(doc.to<JsonObject>());
  String s; serializeJson(doc, s); return s;
}

// ------------------------------------------------------------------ WebSocket
static void handleWsMessage(AsyncWebSocketClient* client, uint8_t* data, size_t len) {
  JsonDocument in, out;
  if (deserializeJson(in, data, len)) {
    out["type"] = "error"; out["error"] = "message is not JSON";
  } else {
    const char* type = in["type"] | "";
    if (pa::handle(client, type, in.as<JsonVariantConst>(), out)) {
      if (out.isNull()) return;          // "identify" has no reply
    } else if (!strcmp(type, "ping")) {
      out["type"] = "pong"; out["req"] = in["req"]; out["t"] = in["t"];
    } else if (!strcmp(type, "get")) {
      out["type"] = "state"; writeState(out["state"].to<JsonObject>());
    } else if (!strcmp(type, "set")) {
      out["type"] = "ack"; out["req"] = in["req"];
      HouseLock l;
      int i = findOutput(in["output"] | "");
      const char* err = i < 0 ? "no such output" : applyCommand(i, in.as<JsonVariantConst>(), in["req"] | "");
      out["ok"] = err == nullptr;
      if (err) out["error"] = err;
      else {
        const Output& o = outputs[i];
        writeOutput(out["output"].to<JsonObject>(), i);
        pa::recordOutput(client->id(), o.id, o.on, (o.kind != KIND_SWITCH && !in["level"].isNull()) ? o.level : -1);
      }
    } else if (!strcmp(type, "appliance")) {
      out["type"] = "ack"; out["req"] = in["req"];
      handleAppliance(client, in.as<JsonVariantConst>(), out.as<JsonObject>());
    } else {
      out["type"] = "error"; out["req"] = in["req"]; out["error"] = "unknown type";
    }
  }
  String s; serializeJson(out, s);
  client->text(s);
}

static void onWsEvent(AsyncWebSocket*, AsyncWebSocketClient* client, AwsEventType type, void* arg, uint8_t* data, size_t len) {
  if (type == WS_EVT_CONNECT) {
    JsonDocument doc;
    doc["type"] = "hello";
    char you[12]; snprintf(you, sizeof you, "c%lu", (unsigned long)client->id());
    doc["you"] = you;
    writeState(doc["state"].to<JsonObject>());
    String s; serializeJson(doc, s);
    client->text(s);
  } else if (type == WS_EVT_DISCONNECT) {
    pa::leave(client->id());
  } else if (type == WS_EVT_DATA) {
    pa::heard(client->id());
    AwsFrameInfo* info = (AwsFrameInfo*)arg;
    if (info->final && info->index == 0 && info->len == len && info->opcode == WS_TEXT) handleWsMessage(client, data, len);
  }
}

// ------------------------------------------------------------------ HTTP
static void sendJson(AsyncWebServerRequest* req, int code, const String& body) {
  AsyncWebServerResponse* res = req->beginResponse(code, "application/json", body);
  res->addHeader("Cache-Control", "no-store");
  req->send(res);
}

static void sendAppFile(AsyncWebServerRequest* req, const AppFile& f) {
  AsyncWebServerResponse* res = req->beginResponse(200, f.type, f.data, f.len);
  if (f.gzip) res->addHeader("Content-Encoding", "gzip");
  res->addHeader("Cache-Control", "no-cache");
  req->send(res);
}

static void setupHttp() {
  DefaultHeaders::Instance().addHeader("Access-Control-Allow-Origin", "*");
  DefaultHeaders::Instance().addHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  DefaultHeaders::Instance().addHeader("Access-Control-Allow-Headers", "Content-Type");

  server.on("/api/state", HTTP_GET, [](AsyncWebServerRequest* req) { sendJson(req, 200, stateJson()); });
  server.on("/api/history", HTTP_GET, [](AsyncWebServerRequest* req) {   // no sensor, so no history
    sendJson(req, 200, "{\"interval_s\":30,\"samples\":[]}");
  });

  // POST /api/outputs/<id>: any output, added ones included
  server.on("/api/outputs/*", HTTP_POST,
    [](AsyncWebServerRequest* req) {
      const char* body = (const char*)req->_tempObject;   // freed by the request
      JsonDocument in;
      if (!body || deserializeJson(in, body)) return sendJson(req, 400, "{\"ok\":false,\"error\":\"body is not JSON\"}");
      String id = req->url().substring(strlen("/api/outputs/"));
      JsonDocument out;
      int code = 200;
      {
        HouseLock l;
        int i = findOutput(id.c_str());
        if (i < 0) {
          code = 404; out["ok"] = false; out["error"] = String("no output \"") + id + "\"";
        } else {
          const char* err = applyCommand(i, in.as<JsonVariantConst>(), nullptr);
          out["ok"] = err == nullptr;
          if (err) { code = 400; out["error"] = err; } else writeOutput(out["output"].to<JsonObject>(), i);
        }
      }
      String s; serializeJson(out, s);
      sendJson(req, code, s);
    },
    nullptr,
    [](AsyncWebServerRequest* req, uint8_t* data, size_t len, size_t index, size_t total) {
      if (total > 512) return;
      if (index == 0) req->_tempObject = calloc(total + 1, 1);
      if (req->_tempObject) memcpy((uint8_t*)req->_tempObject + index, data, len);
    });

  ws.onEvent(onWsEvent);
  server.addHandler(&ws);

  for (size_t i = 0; i < APP_FILE_COUNT; i++) {
    server.on(APP_FILES[i].url, HTTP_GET, [i](AsyncWebServerRequest* req) { sendAppFile(req, APP_FILES[i]); });
    if (!strcmp(APP_FILES[i].url, "/index.html"))
      server.on("/", HTTP_GET, [i](AsyncWebServerRequest* req) { sendAppFile(req, APP_FILES[i]); });
  }

  server.onNotFound([](AsyncWebServerRequest* req) {
    if (req->method() == HTTP_OPTIONS) return req->send(204);   // CORS preflight
    if (req->url().startsWith("/api/")) return sendJson(req, 404, "{\"ok\":false,\"error\":\"not found\"}");
    req->send(404, "text/plain", "Not found");
  });
  server.begin();
}

// ------------------------------------------------------------------ Wi-Fi (joins in the background; voice and button work meanwhile)
static void startWifi() {
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(HOSTNAME);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  wifiStartedAt = millis();
  Serial.printf("[wifi] joining \"%s\"\n", WIFI_SSID);
}

static void serviceWifi() {
  if (apMode) return;
  if (WiFi.status() == WL_CONNECTED) {
    if (!mdnsStarted) {
      mdnsStarted = MDNS.begin(HOSTNAME);
      if (mdnsStarted) MDNS.addService("http", "tcp", 80);
      Serial.printf("[wifi] connected. App: http://%s or http://%s.local\n", WiFi.localIP().toString().c_str(), HOSTNAME);
    }
  } else if (!mdnsStarted && millis() - wifiStartedAt > WIFI_CONNECT_TIMEOUT_MS) {
    apMode = true;
    WiFi.disconnect(true);
    WiFi.mode(WIFI_AP);
    WiFi.softAP(AP_SSID, AP_PASSWORD);
    Serial.printf("[wifi] couldn't join. Connect to \"%s\" and open http://%s\n", AP_SSID, WiFi.softAPIP().toString().c_str());
  }
}

// ------------------------------------------------------------------ events → serial and every open app (in loop)
static void broadcast(JsonDocument& doc) {
  if (!ws.count()) return;
  String s; serializeJson(doc, s);
  ws.textAll(s);
}

static uint32_t quietUntil = 0;

static void drainEvents() {
  Event ev;
  while (xQueueReceive(events, &ev, 0) == pdTRUE) {
    JsonDocument doc;
    switch (ev.kind) {
      case EV_CHANGE: {
        HouseLock l;                     // let go before broadcast(): the WebSocket library has its own lock
        const Output& o = outputs[ev.output];
        if (!o.used) continue;           // removed since
        Serial.printf("[%s] %s (%s)\n", o.id, ev.on ? "ON" : "OFF", BY_NAME[ev.by]);
        if ((int32_t)(quietUntil - millis()) <= 0) matrix::showChange(o.say, o.name, ev.on);   // "all the lights" shows once
        doc["type"] = "state";
        writeState(doc["state"].to<JsonObject>());
        JsonObject c = doc["change"].to<JsonObject>();
        c["output"] = o.id;
        c["on"] = ev.on;
        if (o.kind == KIND_RGB) { char hex[8]; colorHex(o.color, hex); c["color"] = hex; }
        c["by"] = BY_NAME[ev.by];
        if (ev.req[0]) c["req"] = ev.req;
        if (ev.rule) { char r[8]; snprintf(r, sizeof r, "a%u", ev.rule); c["rule"] = r; }
        break;
      }
      case EV_STATE:                     // an appliance was added, changed or removed
        doc["type"] = "state";
        writeState(doc["state"].to<JsonObject>());
        break;
      case EV_WAKE:
        Serial.println("[voice] \"" WAKE_WORD "\" - listening for a command");
        matrix::setListening(true);
        signals::wake();
        doc["type"] = "voice"; doc["event"] = "wake";
        break;
      case EV_COMMAND:
        Serial.printf("[voice] \"%s\"\n", ev.phrase[0] ? ev.phrase : "?");
        signals::command();
        if (ev.cmd >= CMD_ALL_ON) {
          matrix::showText(ev.cmd == CMD_ALL_ON ? "ALL LIGHTS ON" : "ALL LIGHTS OFF");
          quietUntil = millis() + 500;   // the changes it makes follow straight after: don't scroll each one
        }
        doc["type"] = "voice"; doc["event"] = "command";
        if (ev.phrase[0]) {
          doc["phrase"] = ev.phrase;
          doc["does"] = commandDoes(ev.cmd);
        }
        break;
      case EV_TIMEOUT:
        Serial.println("[voice] timeout - say \"" WAKE_WORD "\" again");
        matrix::setListening(false);
        signals::timeout();
        doc["type"] = "voice"; doc["event"] = "timeout";
        break;
    }
    broadcast(doc);
  }
}

// ------------------------------------------------------------------ LED and button
static void updateLed() {
  uint32_t now = millis();
  bool on;
  if (!srReady) on = (now / 100) % 2;                            // fast blink: speech engine not running
  else if ((int32_t)(ackUntil - now) > 0) on = (now / 80) % 2;   // flicker: command accepted
  else on = listening;                                           // steady while waiting for a command
  digitalWrite(PIN_LED, on ? HIGH : LOW);
}

static void pollButton() {
  static bool lastLevel = HIGH, handled = false;
  static uint32_t changedAt = 0;
  bool level = digitalRead(PIN_BUTTON);
  uint32_t now = millis();
  if (level != lastLevel) { lastLevel = level; changedAt = now; handled = false; }
  if (!handled && level == LOW && now - changedAt > 40) {
    handled = true;
    setOutput(BUTTON_OUTPUT, !outputs[BUTTON_OUTPUT].on, -1, -1, BY_BUTTON);
  }
}

// ------------------------------------------------------------------ main
void setup() {
  house = xSemaphoreCreateRecursiveMutex();
  for (size_t i = 0; i < CONFIG_COUNT; i++) {
    const OutputConfig& c = OUTPUTS_CONFIG[i];
    Output& o = outputs[i];
    o = Output{};
    o.used = true;
    strlcpy(o.id, c.id, sizeof o.id);
    strlcpy(o.name, c.name, sizeof o.name);
    strlcpy(o.room, c.room, sizeof o.room);
    strlcpy(o.say, c.say ? c.say : "", sizeof o.say);
    o.kind = c.kind; o.pin = c.pin; o.activeLow = c.activeLow;
    o.on = c.on; o.level = c.level; o.color = RGB_START_COLOR;
    o.mood = c.kind == KIND_RGB;                     // the board's RGB LED: its pins are RGB_PIN_R/G/B
    for (int k = 0; k < 3; k++) o.pins[k] = o.mood ? RGB_PINS[k] : -1;
    attachPins(o);
    writePin(o);
  }
  pinMode(PIN_LED, OUTPUT);
  digitalWrite(PIN_LED, LOW);
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  signals::begin();
  matrix::begin();

  Serial.begin(115200);
  delay(500);
  Serial.printf("\nHomeNode S3 %s - %s (app bundle %s)\n", FW_VERSION, BOARD_NAME, APP_BUNDLE_VERSION);

  events = xQueueCreate(48, sizeof(Event));
  loadOutputs();
  cmdCount[0] = buildCommands(cmdBuf[0]);
  cmdLive = 0;

  // Wi-Fi first, so its buffers get internal RAM before the speech engine takes its share
  startWifi();
  uint8_t mac[6]; WiFi.macAddress(mac);
  char id[24]; snprintf(id, sizeof id, "homenode-%02x%02x%02x", mac[3], mac[4], mac[5]);
  nodeId = id;
  pa::begin();
  setupHttp();

  // INMP441: 24-bit samples in 32-bit slots, L/R to GND → left slot; the driver hands ESP-SR 16-bit samples
  i2s.setPins(PIN_I2S_SCK, PIN_I2S_WS, -1, PIN_I2S_SD);
  i2s.setTimeout(1000);
  if (!i2s.begin(I2S_MODE_STD, SAMPLE_RATE, I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_MONO, I2S_STD_SLOT_LEFT)) {
    Serial.println("[error] I2S init failed - check the INMP441 wiring. The app and button still work.");
    signals::setSpeechOk(false);
    matrix::setSpeechOk(false);
  } else {
    i2s.configureRX(SAMPLE_RATE, I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_MONO, I2S_RX_TRANSFORM_32_TO_16);
    srReady = voice::begin(i2s, cmdBuf[0], cmdCount[0], onVoice);
    if (srReady) Serial.printf("Ready. Say \"" WAKE_WORD "\", then e.g. \"%s\". %d phrases.\n", cmdBuf[0][0].str, cmdCount[0]);
    signals::setSpeechOk(srReady);
    matrix::setSpeechOk(srReady);
    if (!srReady) Serial.println("[error] speech engine failed to start (was the model partition flashed?). The app and button still work.");
  }
  Serial.printf("[mem] free heap %u bytes, free PSRAM %u bytes\n", (unsigned)ESP.getFreeHeap(), (unsigned)ESP.getFreePsram());
}

void loop() {
  static uint32_t lastPush = 0, lastClean = 0;
  uint32_t now = millis();

  pollButton();
  updateLed();
  drainEvents();
  serviceWifi();
  refreshCommands();
  {
    HouseLock l;
    bool anyOn = false;
    for (size_t i = 0; i < MAX_OUTPUTS; i++) {
      const Output& o = outputs[i];
      if (!o.used) continue;
      anyOn |= o.on && isLight(o);
      if (o.mood) signals::setMood(o.on, o.level, o.color);
    }
    matrix::setAnyOn(anyOn);
    if (saveDue) { saveDue = false; saveOutputs(); }
  }
  matrix::loop();
  signals::loop();

  if (now - lastPush >= TELEMETRY_MS) {
    lastPush = now;
    JsonDocument doc;
    doc["type"] = "telemetry";
    JsonObject n = doc["node"].to<JsonObject>();
    if (apMode) n["rssi"] = nullptr; else n["rssi"] = WiFi.RSSI();
    n["uptime_s"] = now / 1000;
    broadcast(doc);
  }
  if (now - lastClean >= 1000) { lastClean = now; ws.cleanupClients(); }
  pa::loop();
  delay(5);
}
