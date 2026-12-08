// HomeNode firmware — ESP32 (Arduino core 3.x)
//
// One ESP32 per room. It joins your Wi-Fi, reads a temperature/humidity sensor, drives relays, a
// PWM dimmer and an RGB LED (whose colour the app's background follows), and serves the web app plus a small API on port 80 (full contract in docs/API.md):
//
//   GET  /api/state           full state (node, sensors, outputs, comfort band)
//   GET  /api/history         the last hour of samples, oldest first
//   POST /api/outputs/<id>    {"on":true} | {"level":40} | {"color":"#ff3366"} (the RGB LED) | any of them
//   WS   /ws                  pushes hello/state/telemetry/sample/people/automations;
//                             accepts set/ping/get/identify/automation (people_automations.h)
//   /                         the app, from LittleFS (upload the data/ folder)
//
// Libraries (Arduino Library Manager):
//   ESP Async WebServer + Async TCP (both by ESP32Async), ArduinoJson 7 (Benoit Blanchon),
//   DHT sensor library + Adafruit Unified Sensor (only when SENSOR_TYPE is SENSOR_DHT22).

#include <WiFi.h>
#include <ESPmDNS.h>
#include <LittleFS.h>
#include <AsyncTCP.h>
#include <ESPAsyncWebServer.h>
#include <ArduinoJson.h>
#include "config.h"
#include "secrets.h"   // copy secrets.example.h → secrets.h

#if ESP_ARDUINO_VERSION_MAJOR < 3
#error "HomeNode needs the ESP32 Arduino core 3.x (Boards Manager → esp32 by Espressif)."
#endif

#if SENSOR_TYPE == SENSOR_DHT22
#include <DHT.h>
DHT dht(DHT_PIN, DHT22);
#endif

static const int PROTO = 1;

AsyncWebServer server(80);
AsyncWebSocket ws("/ws");

#include "people_automations.h"   // who's here, automations, the clock (same file as the voice-light sketch)

String nodeId;
bool apMode = false;

// ----------------------------------------------------------------- sensor state
float temperatureC = NAN, humidityPct = NAN;
bool sensorOk = false;

// ----------------------------------------------------------------- history ring buffer (the last hour)
float histT[HISTORY_LEN], histH[HISTORY_LEN];
size_t histHead = 0, histCount = 0;   // histHead = next slot to write

void pushHistory(float t, float h) {
  histT[histHead] = t;
  histH[histHead] = h;
  histHead = (histHead + 1) % HISTORY_LEN;
  if (histCount < HISTORY_LEN) histCount++;
}

static float round1(float v) { return roundf(v * 10.0f) / 10.0f; }

// ----------------------------------------------------------------- outputs → pins
static const uint8_t RGB_PINS[3] = { RGB_PIN_R, RGB_PIN_G, RGB_PIN_B };

void applyOutput(const Output& o) {
  if (o.kind == KIND_SWITCH) {
    bool level = o.on ^ RELAY_ACTIVE_LOW;   // active-low relays switch on at LOW
    digitalWrite(o.pin, level ? HIGH : LOW);
  } else if (o.kind == KIND_RGB) {
    // each channel's 0–255 scaled by the brightness (level); a common-anode LED lights at LOW, so invert
    uint32_t maxDuty = (1u << PWM_BITS) - 1;
    for (int k = 0; k < 3; k++) {
      uint32_t c = (o.color >> (16 - 8 * k)) & 0xFF;
      uint32_t duty = o.on ? c * o.level * maxDuty / (255u * 100u) : 0;
      ledcWrite(RGB_PINS[k], RGB_COMMON_ANODE ? maxDuty - duty : duty);
    }
  } else {
    uint32_t maxDuty = (1u << PWM_BITS) - 1;
    uint32_t duty = o.on ? (uint32_t)o.level * maxDuty / 100 : 0;
    ledcWrite(o.pin, duty);
  }
}

Output* findOutput(const char* id) {
  if (!id) return nullptr;
  for (size_t i = 0; i < OUTPUT_COUNT; i++)
    if (strcmp(OUTPUTS[i].id, id) == 0) return &OUTPUTS[i];
  return nullptr;
}

// "#rrggbb" → 0xRRGGBB; false if it isn't one
static bool parseColor(const char* s, uint32_t& out) {
  if (!s || s[0] != '#' || strlen(s) != 7) return false;
  for (int i = 1; i < 7; i++) if (!isxdigit((unsigned char)s[i])) return false;
  out = strtoul(s + 1, nullptr, 16);
  return true;
}
static void colorHex(uint32_t c, char out[8]) { snprintf(out, 8, "#%06lx", (unsigned long)(c & 0xFFFFFF)); }

// Same rules as the mock: level 0–100, dimmers and the RGB LED only; a level without "on" switches on when > 0;
// "on" keeps the last level, or 100 if that was 0. "color" ("#rrggbb", the RGB LED only) without "on" switches it on.
// Returns nullptr on success, or an error message.
const char* applyCommand(Output& o, JsonVariantConst cmd) {
  bool hasOn = cmd["on"].is<bool>();
  bool hasLevel = !cmd["level"].isNull();
  bool hasColor = !cmd["color"].isNull();
  if (!hasOn && !hasLevel && !hasColor) return "send \"on\", \"level\" or \"color\"";
  uint32_t color = o.color;
  if (hasColor) {
    if (o.kind != KIND_RGB) return "this output has no colour";
    if (!parseColor(cmd["color"].as<const char*>(), color)) return "color must be \"#rrggbb\"";
  }
  if (hasLevel) {
    if (o.kind == KIND_SWITCH) return "this output is not a dimmer";
    int lv = cmd["level"].as<int>();
    if (lv < 0 || lv > 100) return "level must be 0-100";
    o.level = lv;
    if (!hasOn) o.on = lv > 0;
  }
  if (hasColor) { o.color = color; if (!hasOn && !hasLevel) o.on = true; }   // picking a colour lights it
  if (hasOn) o.on = cmd["on"].as<bool>();
  if (o.kind != KIND_SWITCH && o.on && o.level == 0) o.level = 100;   // "on" after being slid to 0: light up
  o.by = "app";
  o.changedAt = millis();
  applyOutput(o);
  Serial.printf("set %s on=%d level=%d color=%06lx\n", o.id, o.on, o.level, (unsigned long)o.color);
  return nullptr;
}

// ----------------------------------------------------------------- JSON builders
void writeOutput(JsonObject j, const Output& o) {
  j["id"] = o.id;
  j["name"] = o.name;
  j["kind"] = o.kind == KIND_DIMMER ? "dimmer" : o.kind == KIND_RGB ? "rgb" : "switch";
  j["pin"] = o.pin;
  j["on"] = o.on;
  if (o.kind != KIND_SWITCH) j["level"] = o.level;
  if (o.kind == KIND_RGB) {
    char hex[8]; colorHex(o.color, hex);
    j["color"] = hex;
    JsonArray pins = j["pins"].to<JsonArray>();
    for (uint8_t p : RGB_PINS) pins.add(p);
  }
  j["room"] = o.room ? o.room : "living";
  j["by"] = o.by;
  j["changed_ago_s"] = (millis() - o.changedAt) / 1000;
}

void writeSensors(JsonObject s) {
  s["ok"] = sensorOk;
  if (!isnan(temperatureC)) s["temperature_c"] = round1(temperatureC);
  if (!isnan(humidityPct)) s["humidity_pct"] = round1(humidityPct);
}

void writeState(JsonObject st) {
  st["proto"] = PROTO;
  JsonObject n = st["node"].to<JsonObject>();
  n["id"] = nodeId;
  n["name"] = NODE_NAME;
  n["fw"] = FW_VERSION;
  n["ip"] = apMode ? WiFi.softAPIP().toString() : WiFi.localIP().toString();
  if (apMode) n["rssi"] = nullptr; else n["rssi"] = WiFi.RSSI();
  n["uptime_s"] = millis() / 1000;
  n["heap_free"] = ESP.getFreeHeap();
  n["sensor"] = SENSOR_TYPE == SENSOR_DHT22 ? "dht22" : "simulated";
  writeSensors(st["sensors"].to<JsonObject>());
  JsonArray outs = st["outputs"].to<JsonArray>();
  for (size_t i = 0; i < OUTPUT_COUNT; i++) writeOutput(outs.add<JsonObject>(), OUTPUTS[i]);
  JsonObject c = st["comfort"].to<JsonObject>();
  c["min_c"] = COMFORT_MIN_C;
  c["max_c"] = COMFORT_MAX_C;
  pa::writeState(st);
}

String stateJson() {
  JsonDocument doc;
  writeState(doc.to<JsonObject>());
  String s; serializeJson(doc, s); return s;
}

// {"type":"hello"|"state","state":{…}}; hello also says which entry in "people" is the receiver
String stateMessage(const char* type, uint32_t you) {   // you: 0 for none
  JsonDocument doc;
  doc["type"] = type;
  if (you) { char id[12]; snprintf(id, sizeof id, "c%lu", (unsigned long)you); doc["you"] = id; }
  writeState(doc["state"].to<JsonObject>());
  String s; serializeJson(doc, s); return s;
}

// {"type":"state","state":{…},"change":{"output":…,"on":…,"by":"app","req":…,"rule":…}}
void broadcastChange(const Output& o, const char* req, const char* rule) {
  if (!ws.count()) return;
  JsonDocument doc;
  doc["type"] = "state";
  writeState(doc["state"].to<JsonObject>());
  JsonObject c = doc["change"].to<JsonObject>();
  c["output"] = o.id;
  c["on"] = o.on;
  if (o.kind == KIND_RGB) { char hex[8]; colorHex(o.color, hex); c["color"] = hex; }
  c["by"] = o.by;
  if (req && *req) c["req"] = req;
  if (rule && *rule) c["rule"] = rule;
  String s; serializeJson(doc, s);
  ws.textAll(s);
}

// ----------------------------------------------------------------- automations: what this board offers them
static bool autoHasTemperature() { return true; }   // a DHT22, or the simulated sensor
static float autoTemperature() { return sensorOk ? temperatureC : NAN; }
static const char* autoOutputName(const char* id) { Output* o = findOutput(id); return o ? o->name : nullptr; }
static void autoSwitch(const char* output, bool on, uint16_t rule) {
  Output* o = findOutput(output);
  if (!o) return;
  o->on = on;
  if (o->kind != KIND_SWITCH && on && o->level == 0) o->level = 100;
  o->by = "automation";
  o->changedAt = millis();
  applyOutput(*o);
  char r[8]; snprintf(r, sizeof r, "a%u", rule);
  broadcastChange(*o, nullptr, r);
}

// ----------------------------------------------------------------- WebSocket
void handleWsMessage(AsyncWebSocketClient* client, uint8_t* data, size_t len) {
  JsonDocument in;
  JsonDocument out;
  if (deserializeJson(in, data, len)) {
    out["type"] = "error"; out["error"] = "message is not JSON";
  } else {
    const char* type = in["type"] | "";
    if (pa::handle(client, type, in.as<JsonVariantConst>(), out)) {
      if (out.isNull()) return;          // "identify" has no reply
    } else if (!strcmp(type, "ping")) {
      out["type"] = "pong"; out["req"] = in["req"]; out["t"] = in["t"];
    } else if (!strcmp(type, "get")) {
      client->text(stateMessage("state", 0));
      return;
    } else if (!strcmp(type, "set")) {
      out["type"] = "ack"; out["req"] = in["req"];
      Output* o = findOutput(in["output"].as<const char*>());
      const char* err = o ? applyCommand(*o, in.as<JsonVariantConst>()) : "no such output";
      out["ok"] = err == nullptr;
      if (err) out["error"] = err;
      else {
        writeOutput(out["output"].to<JsonObject>(), *o);
        broadcastChange(*o, in["req"] | "", nullptr);
        pa::recordOutput(client->id(), o->id, o->on, (o->kind != KIND_SWITCH && !in["level"].isNull()) ? o->level : -1);
      }
    } else {
      out["type"] = "error"; out["req"] = in["req"]; out["error"] = "unknown type";
    }
  }
  String s; serializeJson(out, s);
  client->text(s);
}

void onWsEvent(AsyncWebSocket*, AsyncWebSocketClient* client, AwsEventType type, void* arg, uint8_t* data, size_t len) {
  if (type == WS_EVT_CONNECT) {
    Serial.printf("ws #%u connected from %s\n", (unsigned)client->id(), client->remoteIP().toString().c_str());
    client->text(stateMessage("hello", client->id()));
  } else if (type == WS_EVT_DISCONNECT) {
    Serial.printf("ws #%u gone\n", (unsigned)client->id());
    pa::leave(client->id());
  } else if (type == WS_EVT_DATA) {
    pa::heard(client->id());
    AwsFrameInfo* info = (AwsFrameInfo*)arg;
    // our messages are small: handle only whole, single-frame text messages
    if (info->final && info->index == 0 && info->len == len && info->opcode == WS_TEXT) handleWsMessage(client, data, len);
  }
}

// ----------------------------------------------------------------- HTTP
void sendJson(AsyncWebServerRequest* req, int code, const String& body) {
  AsyncWebServerResponse* res = req->beginResponse(code, "application/json", body);
  res->addHeader("Cache-Control", "no-store");
  req->send(res);
}

void setupHttp() {
  // let an app opened from another address (a laptop, a dev server) call the node
  DefaultHeaders::Instance().addHeader("Access-Control-Allow-Origin", "*");
  DefaultHeaders::Instance().addHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  DefaultHeaders::Instance().addHeader("Access-Control-Allow-Headers", "Content-Type");

  server.on("/api/state", HTTP_GET, [](AsyncWebServerRequest* req) { sendJson(req, 200, stateJson()); });

  server.on("/api/history", HTTP_GET, [](AsyncWebServerRequest* req) {
    JsonDocument doc;
    doc["interval_s"] = HISTORY_INTERVAL_S;
    JsonArray samples = doc["samples"].to<JsonArray>();
    size_t start = (histHead + HISTORY_LEN - histCount) % HISTORY_LEN;   // oldest first
    for (size_t k = 0; k < histCount; k++) {
      size_t i = (start + k) % HISTORY_LEN;
      JsonArray s = samples.add<JsonArray>();
      s.add(round1(histT[i]));
      s.add(round1(histH[i]));
    }
    String body; serializeJson(doc, body);
    sendJson(req, 200, body);
  });

  // POST /api/outputs/<id> — one route per output; the body is collected first, then handled
  for (size_t i = 0; i < OUTPUT_COUNT; i++) {
    String path = String("/api/outputs/") + OUTPUTS[i].id;
    server.on(path.c_str(), HTTP_POST,
      [i](AsyncWebServerRequest* req) {
        const char* body = (const char*)req->_tempObject;   // freed by the request
        JsonDocument in;
        if (!body || deserializeJson(in, body)) return sendJson(req, 400, "{\"ok\":false,\"error\":\"body is not JSON\"}");
        const char* err = applyCommand(OUTPUTS[i], in.as<JsonVariantConst>());
        JsonDocument out;
        out["ok"] = err == nullptr;
        if (err) out["error"] = err; else writeOutput(out["output"].to<JsonObject>(), OUTPUTS[i]);
        String s; serializeJson(out, s);
        sendJson(req, err ? 400 : 200, s);
        if (!err) broadcastChange(OUTPUTS[i], nullptr, nullptr);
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

  // the app itself, uploaded to LittleFS from the data/ folder
  server.serveStatic("/", LittleFS, "/").setDefaultFile("index.html").setCacheControl("no-cache");

  server.onNotFound([](AsyncWebServerRequest* req) {
    if (req->method() == HTTP_OPTIONS) return req->send(204);   // CORS preflight
    if (req->url().startsWith("/api/")) return sendJson(req, 404, "{\"ok\":false,\"error\":\"not found\"}");
    req->send(404, "text/plain", "Not found. Did you upload the app to LittleFS?");
  });

  server.begin();
}

// ----------------------------------------------------------------- Wi-Fi
void setupWifi() {
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(HOSTNAME);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.printf("Joining \"%s\"", WIFI_SSID);
  uint32_t t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < WIFI_CONNECT_TIMEOUT_MS) { delay(300); Serial.print('.'); }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("Connected. Open http://%s or http://%s.local\n", WiFi.localIP().toString().c_str(), HOSTNAME);
  } else {
    // couldn't join: open our own network so the app still works at 192.168.4.1
    apMode = true;
    WiFi.mode(WIFI_AP);
    WiFi.softAP(AP_SSID, AP_PASSWORD);
    Serial.printf("No Wi-Fi. Join \"%s\" and open http://%s\n", AP_SSID, WiFi.softAPIP().toString().c_str());
  }
  if (MDNS.begin(HOSTNAME)) MDNS.addService("http", "tcp", 80);
}

// ----------------------------------------------------------------- sensor
void readSensor() {
#if SENSOR_TYPE == SENSOR_DHT22
  float t = dht.readTemperature(), h = dht.readHumidity();
  sensorOk = !isnan(t) && !isnan(h);
  if (sensorOk) { temperatureC = t; humidityPct = h; }   // keep the last good reading otherwise
#else
  // a slow warm room; the fan (if there is one called "fan") pulls it down
  Output* fan = findOutput("fan");
  bool fanOn = fan && fan->on;
  if (isnan(temperatureC)) { temperatureC = 25.5; humidityPct = 58.0; }
  float dt = SENSOR_READ_MS / 1000.0f;
  temperatureC += ((fanOn ? 23.2f : 27.6f) - temperatureC) * 0.004f * dt + (random(-15, 16) / 1000.0f);
  humidityPct  += ((fanOn ? 54.0f : 62.0f) - humidityPct) * 0.003f * dt + (random(-40, 41) / 1000.0f);
  sensorOk = true;
#endif
}

// ----------------------------------------------------------------- main
void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println("\nHomeNode " FW_VERSION);

  uint8_t mac[6]; WiFi.macAddress(mac);
  char id[20]; snprintf(id, sizeof id, "homenode-%02x%02x%02x", mac[3], mac[4], mac[5]);
  nodeId = id;

  for (size_t i = 0; i < OUTPUT_COUNT; i++) {
    Output& o = OUTPUTS[i];
    if (o.kind == KIND_SWITCH) pinMode(o.pin, OUTPUT);
    else if (o.kind == KIND_RGB) for (uint8_t p : RGB_PINS) ledcAttach(p, PWM_FREQ_HZ, PWM_BITS);
    else ledcAttach(o.pin, PWM_FREQ_HZ, PWM_BITS);
    applyOutput(o);
  }

#if SENSOR_TYPE == SENSOR_DHT22
  dht.begin();
#endif

  if (!LittleFS.begin(true)) Serial.println("LittleFS failed to mount; the API still works, the app page won't.");
  pa::begin();
  setupWifi();
  setupHttp();
  readSensor();
  if (sensorOk) pushHistory(temperatureC, humidityPct);
}

void loop() {
  static uint32_t lastRead = 0, lastPush = 0, lastSample = 0, lastClean = 0;
  uint32_t now = millis();

  if (now - lastRead >= SENSOR_READ_MS) { lastRead = now; readSensor(); }

  if (now - lastPush >= TELEMETRY_MS && ws.count()) {
    lastPush = now;
    JsonDocument doc;
    doc["type"] = "telemetry";
    writeSensors(doc["sensors"].to<JsonObject>());
    JsonObject n = doc["node"].to<JsonObject>();
    if (apMode) n["rssi"] = nullptr; else n["rssi"] = WiFi.RSSI();
    n["uptime_s"] = now / 1000;
    String s; serializeJson(doc, s);
    ws.textAll(s);
  }

  if (now - lastSample >= HISTORY_INTERVAL_S * 1000UL) {
    lastSample = now;
    if (sensorOk) {
      pushHistory(temperatureC, humidityPct);
      JsonDocument doc;
      doc["type"] = "sample";
      doc["interval_s"] = HISTORY_INTERVAL_S;
      JsonArray s = doc["sample"].to<JsonArray>();
      s.add(round1(temperatureC));
      s.add(round1(humidityPct));
      String out; serializeJson(doc, out);
      if (ws.count()) ws.textAll(out);
    }
  }

  if (now - lastClean >= 1000) { lastClean = now; ws.cleanupClients(); }
  pa::loop();
}
