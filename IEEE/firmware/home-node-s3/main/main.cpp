// HomeNode S3 - the room node on the IEEE Group 1 PCB (ESP32-S3), with on-chip "Hey Nova" voice control.
//
// Every room's lights are switched four ways, and all of them stay in sync in every open app:
//   1. the app      (WebSocket "set", or HTTP POST /api/outputs/<id>; protocol: IEEE/docs/API.md)
//   2. voice        "Hey Nova" ... "turn on the kitchen light"  (ESP-SR WakeNet10 + MultiNet7, no internet)
//   3. the button   BOOT toggles the living-room light (the PCB's relay)
//   4. automations  rules the apps add, run here (people_automations.h, shared with the other firmwares)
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
#include "ESP_SR.h"
#include "board.h"
#if __has_include("secrets.h")
#include "secrets.h"       // copy secrets.example.h → secrets.h, and fill in your Wi-Fi
#else
#warning "main/secrets.h is missing: built with secrets.example.h, so the board opens its own HomeNode-Setup network"
#include "secrets.example.h"
#endif
#include "app_bundle.h"    // node IEEE/tools/bundle-app.mjs IEEE/firmware/home-node-s3/main/app_bundle.h

static const uint32_t SAMPLE_RATE = 16000;   // ESP-SR wants 16 kHz, 16-bit mono

// ------------------------------------------------------------------ who changed an output
enum By : uint8_t { BY_BOOT, BY_APP, BY_VOICE, BY_BUTTON, BY_AUTOMATION };
static const char* BY_NAME[] = {"boot", "app", "voice", "button", "automation"};

struct OutState { uint8_t by = BY_BOOT; uint32_t changedAt = 0; };
static OutState outState[OUTPUT_COUNT];

// Four tasks touch the outputs: ESP-SR (voice), AsyncTCP (app), loop() (button, automations).
// Outputs change under a spinlock; telling the apps is queued and done from loop().
enum EventKind : uint8_t { EV_CHANGE, EV_WAKE, EV_COMMAND, EV_TIMEOUT };
struct Event {
  EventKind kind;
  uint8_t by;
  int16_t output;   // EV_CHANGE: index into OUTPUTS
  int16_t phrase;   // EV_COMMAND: index into commands
  bool on;
  uint16_t rule;    // EV_CHANGE by an automation
  char req[16];     // EV_CHANGE from the app's WebSocket: its request id
};
static QueueHandle_t events;
static portMUX_TYPE outMux = portMUX_INITIALIZER_UNLOCKED;

I2SClass i2s;
AsyncWebServer server(80);
AsyncWebSocket ws("/ws");

#include "../../home-node/people_automations.h"   // who's here, automations, the clock

static String nodeId;
static bool apMode = false, mdnsStarted = false, srReady = false;
static uint32_t wifiStartedAt = 0;

static void queueEvent(EventKind kind, uint8_t by = 0, int16_t output = -1, bool on = false, int16_t phrase = -1,
                       const char* req = nullptr, uint16_t rule = 0) {
  Event ev = {kind, by, output, phrase, on, rule, {0}};
  if (req) strlcpy(ev.req, req, sizeof ev.req);
  xQueueSend(events, &ev, 0);   // never block voice or network; a full queue drops the event
}

// ------------------------------------------------------------------ outputs → pins
static void writePin(const Output& o) {   // call with outMux held, or before the tasks start
  if (o.kind == KIND_SWITCH) {
    digitalWrite(o.pin, (o.on != o.activeLow) ? HIGH : LOW);
  } else {
    uint32_t maxDuty = (1u << PWM_BITS) - 1;
    uint32_t duty = o.on ? (uint32_t)o.level * maxDuty / 100 : 0;
    if (o.activeLow) duty = maxDuty - duty;
    ledcWrite(o.pin, duty);
  }
}

static int findOutput(const char* id) {
  if (!id) return -1;
  for (size_t i = 0; i < OUTPUT_COUNT; i++) if (!strcmp(OUTPUTS[i].id, id)) return i;
  return -1;
}

// The one way any output changes. level: -1 = keep. Same rules as the home-node firmware and the mock:
// a level without "on" switches on above 0; "on" keeps the last level, or 100 if that was 0.
static void setOutput(int i, int on, int level, uint8_t by, const char* req = nullptr, uint16_t rule = 0) {
  Output& o = OUTPUTS[i];
  portENTER_CRITICAL(&outMux);
  if (level >= 0) { o.level = level; if (on < 0) o.on = level > 0; }
  if (on >= 0) o.on = on;
  if (o.kind == KIND_DIMMER && o.on && o.level == 0) o.level = 100;
  outState[i].by = by;
  outState[i].changedAt = millis();
  bool now = o.on;
  writePin(o);
  portEXIT_CRITICAL(&outMux);
  queueEvent(EV_CHANGE, by, i, now, -1, req, rule);
}

// the app's {"on":…,"level":…}: nullptr when done, or why not
static const char* applyCommand(int i, JsonVariantConst cmd, const char* req) {
  bool hasOn = cmd["on"].is<bool>();
  bool hasLevel = !cmd["level"].isNull();
  if (!hasOn && !hasLevel) return "send \"on\" or \"level\"";
  int level = -1;
  if (hasLevel) {
    if (OUTPUTS[i].kind != KIND_DIMMER) return "this output is not a dimmer";
    level = cmd["level"].as<int>();
    if (level < 0 || level > 100) return "level must be 0-100";
  }
  setOutput(i, hasOn ? cmd["on"].as<bool>() : -1, level, BY_APP, req);
  return nullptr;
}

// ------------------------------------------------------------------ automations: what this board offers them
static bool autoHasTemperature() { return false; }   // no sensor on this PCB
static float autoTemperature() { return NAN; }
static const char* autoOutputName(const char* id) { int i = findOutput(id); return i < 0 ? nullptr : OUTPUTS[i].name; }
static void autoSwitch(const char* output, bool on, uint16_t rule) {
  int i = findOutput(output);
  if (i >= 0) setOutput(i, on, -1, BY_AUTOMATION, nullptr, rule);
}

// ------------------------------------------------------------------ voice commands, built from OUTPUTS[].say
// command id: 2*i = turn output i on, 2*i+1 = off; then everything on/off.
static const int CMD_ALL_ON = 2 * OUTPUT_COUNT, CMD_ALL_OFF = CMD_ALL_ON + 1;
static sr_cmd_t commands[2 * OUTPUT_COUNT + 6];
static int commandCount = 0;

static void addCommand(int id, const char* fmt, const char* what) {
  sr_cmd_t& c = commands[commandCount++];
  c.command_id = id;
  snprintf(c.str, sizeof c.str, fmt, what);
}
static void buildCommands() {
  for (size_t i = 0; i < OUTPUT_COUNT; i++) {
    if (!OUTPUTS[i].say) continue;
    addCommand(2 * i, "turn on the %s", OUTPUTS[i].say);
    addCommand(2 * i + 1, "turn off the %s", OUTPUTS[i].say);
  }
  // the short forms the voice light understood, for the PCB's own light
  addCommand(2 * BUTTON_OUTPUT, "turn on the %s", "light");
  addCommand(2 * BUTTON_OUTPUT + 1, "turn off the %s", "light");
  addCommand(CMD_ALL_ON, "turn on all the %s", "lights");
  addCommand(CMD_ALL_OFF, "turn off all the %s", "lights");
}
static const char* commandDoes(int id) { return (id == CMD_ALL_ON || (id < CMD_ALL_ON && id % 2 == 0)) ? "on" : "off"; }

static volatile bool listening = false;
static volatile uint32_t ackUntil = 0, heard = 0, lastHeardAt = 0;
static volatile int16_t lastPhrase = -1;

static void runCommand(int id) {
  if (id == CMD_ALL_ON || id == CMD_ALL_OFF) {
    for (size_t i = 0; i < OUTPUT_COUNT; i++)
      if (strcmp(OUTPUTS[i].id, "fan")) setOutput(i, id == CMD_ALL_ON, -1, BY_VOICE);   // lights, not the fan
  } else if (id >= 0 && id < CMD_ALL_ON) {
    setOutput(id / 2, id % 2 == 0, -1, BY_VOICE);
  }
}

static void onSrEvent(sr_event_t event, int command_id, int phrase_id) {   // in the ESP-SR task
  switch (event) {
    case SR_EVENT_WAKEWORD:
      listening = true;
      ESP_SR.setMode(SR_MODE_COMMAND);
      queueEvent(EV_WAKE);
      break;
    case SR_EVENT_WAKEWORD_CHANNEL:
      ESP_SR.setMode(SR_MODE_COMMAND);
      break;
    case SR_EVENT_COMMAND: {
      int16_t p = (phrase_id >= 0 && phrase_id < commandCount) ? phrase_id : -1;
      heard = heard + 1;
      lastPhrase = p;
      lastHeardAt = millis();
      queueEvent(EV_COMMAND, BY_VOICE, -1, false, p);
      runCommand(command_id);
      ackUntil = millis() + 600;
      ESP_SR.setMode(SR_MODE_COMMAND);   // a follow-up command works until the timeout
      break;
    }
    case SR_EVENT_TIMEOUT:
      listening = false;
      ESP_SR.setMode(SR_MODE_WAKEWORD);
      queueEvent(EV_TIMEOUT);
      break;
    default: break;
  }
}

// ------------------------------------------------------------------ JSON for the app (docs/API.md)
static uint32_t agoS(uint32_t then) { return (millis() - then) / 1000; }

static void writeOutput(JsonObject j, int i) {
  const Output& o = OUTPUTS[i];
  j["id"] = o.id;
  j["name"] = o.name;
  j["kind"] = o.kind == KIND_DIMMER ? "dimmer" : "switch";
  j["pin"] = o.pin;
  j["room"] = o.room;
  j["on"] = o.on;
  if (o.kind == KIND_DIMMER) j["level"] = o.level;
  j["by"] = BY_NAME[outState[i].by];
  j["changed_ago_s"] = agoS(outState[i].changedAt);
}

static void writeState(JsonObject st) {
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
  for (size_t i = 0; i < OUTPUT_COUNT; i++) writeOutput(outs.add<JsonObject>(), i);

  JsonObject v = st["voice"].to<JsonObject>();
  v["ready"] = srReady;
  v["wake_word"] = WAKE_WORD;
  v["listening"] = (bool)listening;
  v["heard"] = (uint32_t)heard;
  if (lastPhrase >= 0) {
    JsonObject last = v["last"].to<JsonObject>();
    last["phrase"] = commands[lastPhrase].str;
    last["ago_s"] = agoS(lastHeardAt);
  } else {
    v["last"] = nullptr;
  }
  JsonArray phrases = v["phrases"].to<JsonArray>();
  for (int i = 0; i < commandCount; i++) {
    JsonObject p = phrases.add<JsonObject>();
    p["phrase"] = commands[i].str;
    p["does"] = commandDoes(commands[i].command_id);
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
      int i = findOutput(in["output"] | "");
      const char* err = i < 0 ? "no such output" : applyCommand(i, in.as<JsonVariantConst>(), in["req"] | "");
      out["ok"] = err == nullptr;
      if (err) out["error"] = err;
      else {
        writeOutput(out["output"].to<JsonObject>(), i);
        pa::recordOutput(client->id(), OUTPUTS[i].id, OUTPUTS[i].on,
                         (OUTPUTS[i].kind == KIND_DIMMER && !in["level"].isNull()) ? OUTPUTS[i].level : -1);
      }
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
    sendJson(req, 200, "{\"interval_s\":0,\"samples\":[]}");
  });

  for (size_t i = 0; i < OUTPUT_COUNT; i++) {
    String path = String("/api/outputs/") + OUTPUTS[i].id;
    server.on(path.c_str(), HTTP_POST,
      [i](AsyncWebServerRequest* req) {
        const char* body = (const char*)req->_tempObject;   // freed by the request
        JsonDocument in;
        if (!body || deserializeJson(in, body)) return sendJson(req, 400, "{\"ok\":false,\"error\":\"body is not JSON\"}");
        const char* err = applyCommand(i, in.as<JsonVariantConst>(), nullptr);
        JsonDocument out;
        out["ok"] = err == nullptr;
        if (err) out["error"] = err; else writeOutput(out["output"].to<JsonObject>(), i);
        String s; serializeJson(out, s);
        sendJson(req, err ? 400 : 200, s);
      },
      nullptr,
      [](AsyncWebServerRequest* req, uint8_t* data, size_t len, size_t index, size_t total) {
        if (total > 512) return;
        if (index == 0) req->_tempObject = calloc(total + 1, 1);
        if (req->_tempObject) memcpy((uint8_t*)req->_tempObject + index, data, len);
      });
  }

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

static void drainEvents() {
  Event ev;
  while (xQueueReceive(events, &ev, 0) == pdTRUE) {
    JsonDocument doc;
    switch (ev.kind) {
      case EV_CHANGE: {
        const Output& o = OUTPUTS[ev.output];
        Serial.printf("[%s] %s (%s)\n", o.id, ev.on ? "ON" : "OFF", BY_NAME[ev.by]);
        doc["type"] = "state";
        writeState(doc["state"].to<JsonObject>());
        JsonObject c = doc["change"].to<JsonObject>();
        c["output"] = o.id;
        c["on"] = ev.on;
        c["by"] = BY_NAME[ev.by];
        if (ev.req[0]) c["req"] = ev.req;
        if (ev.rule) { char r[8]; snprintf(r, sizeof r, "a%u", ev.rule); c["rule"] = r; }
        break;
      }
      case EV_WAKE:
        Serial.println("[voice] \"" WAKE_WORD "\" - listening for a command");
        doc["type"] = "voice"; doc["event"] = "wake";
        break;
      case EV_COMMAND:
        Serial.printf("[voice] \"%s\"\n", ev.phrase >= 0 ? commands[ev.phrase].str : "?");
        doc["type"] = "voice"; doc["event"] = "command";
        if (ev.phrase >= 0) {
          doc["phrase"] = commands[ev.phrase].str;
          doc["does"] = commandDoes(commands[ev.phrase].command_id);
        }
        break;
      case EV_TIMEOUT:
        Serial.println("[voice] timeout - say \"" WAKE_WORD "\" again");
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
    setOutput(BUTTON_OUTPUT, !OUTPUTS[BUTTON_OUTPUT].on, -1, BY_BUTTON);
  }
}

// ------------------------------------------------------------------ main
void setup() {
  for (size_t i = 0; i < OUTPUT_COUNT; i++) {
    Output& o = OUTPUTS[i];
    if (o.kind == KIND_SWITCH) pinMode(o.pin, OUTPUT);
    else ledcAttach(o.pin, PWM_FREQ_HZ, PWM_BITS);
    writePin(o);
  }
  pinMode(PIN_LED, OUTPUT);
  digitalWrite(PIN_LED, LOW);
  pinMode(PIN_BUTTON, INPUT_PULLUP);

  Serial.begin(115200);
  delay(500);
  Serial.printf("\nHomeNode S3 %s - %s (app bundle %s)\n", FW_VERSION, BOARD_NAME, APP_BUNDLE_VERSION);

  events = xQueueCreate(32, sizeof(Event));
  buildCommands();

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
  } else {
    i2s.configureRX(SAMPLE_RATE, I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_MONO, I2S_RX_TRANSFORM_32_TO_16);
    ESP_SR.onEvent(onSrEvent);
    srReady = ESP_SR.begin(i2s, commands, commandCount, SR_CHANNELS_MONO, SR_MODE_WAKEWORD, "M");
    if (srReady) Serial.printf("Ready. Say \"" WAKE_WORD "\", then e.g. \"%s\". %d phrases.\n", commands[0].str, commandCount);
    else Serial.println("[error] speech engine failed to start (was the model partition flashed?). The app and button still work.");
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
