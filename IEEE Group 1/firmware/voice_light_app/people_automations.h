/*
  people_automations.h - "Who's here" and automations for a HomeNode (protocol: IEEE/docs/API.md).

  The same file is in both sketches, IEEE/firmware/home-node and IEEE Group 1/firmware/voice_light_app.
  Keep the two identical: change one, then copy it over the other.

  Who's here: each app sends "identify" (a name typed on that phone, the kind of device, a random key the
  browser keeps, and the time). It is a name tag, not a login: there is no password. The last 8 are kept
  in RAM, online or gone. The first app to connect also gives a node without internet its clock.

  Automations: up to 8 rules, kept in flash and run here, so they work with every phone off.
    every day at HH:MM (node's local time)       -> output on/off
    when the temperature goes above/below N °C    -> output on/off   (boards with a sensor; 0.5 °C hysteresis)
  Each remembers the name of whoever added it.

  The sketch must have `AsyncWebSocket ws` before including this, and define these four (anywhere after):
*/
#pragma once
#include <Preferences.h>
#include <time.h>
#include <sys/time.h>

static bool autoHasTemperature();
static float autoTemperature();                                    // NAN when there's no good reading
static const char *autoOutputName(const char *id);                 // nullptr: no such output
static void autoSwitch(const char *output, bool on, uint16_t rule);  // from loop(); the change says by "automation", rule "a<rule>"

/*
  ...and call:
    pa::begin()                          in setup(), before the web server starts
    pa::loop()                           in loop()
    pa::heard(id) / pa::leave(id)        on WS_EVT_DATA / WS_EVT_DISCONNECT
    pa::recordOutput(id, output, on, level)   after an app's "set" succeeded (shown on that person's card)
    pa::recordAppliance(id, op, name)    after an app's "appliance" succeeded (boards that offer "appliances")
    pa::removeRulesFor(output)           when an output goes away: its automations go with it
    pa::nameOf(id, buf, n)               who sent this message (their "identify" name, or "Someone")
    pa::handle(client, type, in, out)    for every WebSocket message; true when it was "identify" or "automation"
                                         (then send `out` unless it is null)
    pa::writeState(st)                   inside writeState()
  and put "you": "c<client id>" in the hello message.

  Threads: handle()/heard()/leave() run in the AsyncTCP task, loop() in the Arduino task. The data here sits
  behind one mutex, which is never held while calling into the WebSocket library; everything sent to all
  apps goes out from loop().
*/
namespace pa {

static const int MAX_PEOPLE = 8, MAX_RULES = 8;
static const uint32_t SILENT_MS = 30000;          // the app pings every 10 s; 30 s of nothing means it's gone

// one thing a person did from their app: switched an output, added/removed/paused/resumed an automation,
// or added/changed/removed an appliance
struct Act {
  uint8_t kind;                                    // 0 output, 1 automation, 2 appliance
  char output[16]; bool on; int8_t level;          // output (level -1: not a dimmer change)
  char op[8]; char name[41]; int8_t enabled;       // automation (enabled -1: not "enable")
  uint32_t atMs;
};
static const int MAX_ACTS = 6;
struct Person {
  bool used, online;
  Act acts[MAX_ACTS];                              // newest first
  uint8_t actCount;                                // how many of acts[] are filled
  uint32_t total;                                  // activations since the node started
  uint32_t cid;                                    // AsyncWebSocketClient::id()
  char name[49], device[25], key[33];
  uint32_t sinceMs, seenMs, heardMs;
};
enum WhenKind : uint8_t { WHEN_AT, WHEN_ABOVE, WHEN_BELOW };
struct Rule {
  bool used, on, enabled, armed;
  uint16_t id;
  uint8_t when;
  uint16_t atMin;                                  // WHEN_AT: minutes after midnight
  float temp;                                      // WHEN_ABOVE / WHEN_BELOW
  char name[81], output[16], by[49];
  uint32_t createdEpoch, createdMs, lastRunEpoch, lastRunMs;
  int32_t lastKey;                                 // WHEN_AT: day*1440 + minute it last ran, so it runs once
};
struct Change { char op[8]; uint16_t id; char by[49]; char name[81]; int8_t enabled; };

static Person people[MAX_PEOPLE];
static Rule rules[MAX_RULES];
static Change pending[8];
static uint8_t pendingCount = 0;
static uint16_t ruleSeq = 0;
static bool peopleChanged = false, rulesDirty = false, tzDirty = false, ntpStarted = false;
static int tzMin = 0;
static char tzStr[20] = "UTC0";
static SemaphoreHandle_t mux;
static Preferences store;

struct Lock {
  Lock() { xSemaphoreTakeRecursive(mux, portMAX_DELAY); }
  ~Lock() { xSemaphoreGiveRecursive(mux); }
};

// ------------------------------------------------------------------ small helpers
static bool clockSynced() { return time(nullptr) > 1700000000; }   // after Nov 2023: the clock was set
static uint32_t nowEpoch() { return clockSynced() ? (uint32_t)time(nullptr) : 0; }
static uint32_t agoS(uint32_t epoch, uint32_t ms) {
  if (epoch && clockSynced()) { uint32_t n = time(nullptr); return n > epoch ? n - epoch : 0; }
  return (millis() - ms) / 1000;
}

// copy text, dropping control characters and outer spaces, without cutting a UTF-8 character in half
static void copyClean(char *dst, size_t n, const char *src) {
  if (!src) src = "";
  while (*src == ' ') src++;
  size_t j = 0;
  bool cut = false;
  for (; *src; src++) {
    uint8_t c = (uint8_t)*src;
    if (c < 0x20 || c == 0x7f) continue;
    if (j + 1 >= n) { cut = true; break; }
    dst[j++] = (char)c;
  }
  if (cut) {
    size_t k = j;
    while (k && ((uint8_t)dst[k - 1] & 0xC0) == 0x80) k--;          // back to the last character's first byte
    if (k) {
      uint8_t lead = (uint8_t)dst[k - 1];
      size_t want = lead >= 0xF0 ? 4 : lead >= 0xE0 ? 3 : lead >= 0xC0 ? 2 : 1;
      if (j - (k - 1) < want) j = k - 1;
    }
  }
  while (j && dst[j - 1] == ' ') j--;
  dst[j] = 0;
}

static void applyTz() {
  int west = -tzMin;                               // POSIX TZ counts hours west of UTC
  snprintf(tzStr, sizeof tzStr, "UTC%c%d:%02d", west < 0 ? '-' : '+', abs(west) / 60, abs(west) % 60);
  setenv("TZ", tzStr, 1);
  tzset();
}

static void queueChange(const char *op, uint16_t id, const char *by = "", const char *name = "", int8_t enabled = -1) {
  if (pendingCount >= sizeof pending / sizeof pending[0]) return;   // never expected; the list is sent anyway
  Change &c = pending[pendingCount++];
  strlcpy(c.op, op, sizeof c.op);
  c.id = id;
  strlcpy(c.by, by, sizeof c.by);
  strlcpy(c.name, name, sizeof c.name);
  c.enabled = enabled;
}

static Person *personFor(uint32_t cid) {
  for (auto &p : people) if (p.used && p.cid == cid) return &p;
  return nullptr;
}
static Rule *ruleFor(const char *id) {
  if (!id || id[0] != 'a') return nullptr;
  int n = atoi(id + 1);
  for (auto &r : rules) if (r.used && r.id == n) return &r;
  return nullptr;
}

// ------------------------------------------------------------------ flash
static void saveRules() {
  JsonDocument doc;
  JsonArray a = doc.to<JsonArray>();
  for (auto &r : rules) {
    if (!r.used) continue;
    JsonObject o = a.add<JsonObject>();
    o["i"] = r.id; o["n"] = r.name; o["w"] = r.when; o["m"] = r.atMin; o["t"] = r.temp;
    o["o"] = r.output; o["on"] = r.on; o["e"] = r.enabled; o["b"] = r.by; o["c"] = r.createdEpoch;
  }
  String s; serializeJson(doc, s);
  store.putString("autos", s);
  store.putUShort("seq", ruleSeq);
}
static void loadRules() {
  ruleSeq = store.getUShort("seq", 0);
  JsonDocument doc;
  if (deserializeJson(doc, store.getString("autos", "[]"))) return;
  int k = 0;
  for (JsonObjectConst o : doc.as<JsonArrayConst>()) {
    if (k >= MAX_RULES) break;
    Rule &r = rules[k++];
    r = Rule{};
    r.used = true; r.armed = true; r.lastKey = -1;
    r.id = o["i"] | 0; r.when = o["w"] | 0; r.atMin = o["m"] | 0; r.temp = o["t"] | 0.0f;
    r.on = o["on"] | false; r.enabled = o["e"] | true;
    strlcpy(r.name, o["n"] | "", sizeof r.name);
    strlcpy(r.output, o["o"] | "", sizeof r.output);
    strlcpy(r.by, o["b"] | "Someone", sizeof r.by);
    r.createdEpoch = o["c"] | 0u; r.createdMs = millis();
    if (r.id > ruleSeq) ruleSeq = r.id;
  }
}

// ------------------------------------------------------------------ JSON out
static void writeAct(JsonObject o, const Act &a) {
  if (a.kind == 0) {
    o["kind"] = "output"; o["output"] = a.output; o["on"] = a.on;
    if (a.level >= 0) o["level"] = a.level;
  } else if (a.kind == 2) {
    o["kind"] = "appliance"; o["op"] = a.op; o["name"] = a.name;
  } else {
    o["kind"] = "automation"; o["op"] = a.op; o["name"] = a.name;
    if (a.enabled >= 0) o["enabled"] = (bool)a.enabled;
  }
  o["ago_s"] = (millis() - a.atMs) / 1000;
}
static void writePerson(JsonObject o, const Person &p) {
  char id[12]; snprintf(id, sizeof id, "c%lu", (unsigned long)p.cid);
  o["id"] = id; o["name"] = p.name; o["device"] = p.device; o["online"] = p.online;
  o["since_ago_s"] = (millis() - p.sinceMs) / 1000;
  if (!p.online) o["seen_ago_s"] = (millis() - p.seenMs) / 1000;
  o["action_count"] = p.total;
  JsonArray acts = o["actions"].to<JsonArray>();
  for (int i = 0; i < p.actCount; i++) writeAct(acts.add<JsonObject>(), p.acts[i]);
}
static void writePeople(JsonArray a) {
  Lock l;
  for (auto &p : people) if (p.used) writePerson(a.add<JsonObject>(), p);
}
static void writeRule(JsonObject o, const Rule &r) {
  char id[8]; snprintf(id, sizeof id, "a%u", r.id);
  o["id"] = id; o["name"] = r.name;
  JsonObject w = o["when"].to<JsonObject>();
  if (r.when == WHEN_AT) { char hm[8]; snprintf(hm, sizeof hm, "%02u:%02u", r.atMin / 60, r.atMin % 60); w["at"] = hm; }
  else w[r.when == WHEN_ABOVE ? "above_c" : "below_c"] = r.temp;
  JsonObject t = o["then"].to<JsonObject>();
  t["output"] = r.output; t["on"] = r.on;
  o["enabled"] = r.enabled; o["by"] = r.by;
  o["created_ago_s"] = agoS(r.createdEpoch, r.createdMs);
  if (r.lastRunMs) o["last_run_ago_s"] = agoS(r.lastRunEpoch, r.lastRunMs);
}
static void writeRules(JsonArray a) {
  Lock l;
  for (auto &r : rules) if (r.used) writeRule(a.add<JsonObject>(), r);
}
static void writeState(JsonObject st) {
  writePeople(st["people"].to<JsonArray>());
  writeRules(st["automations"].to<JsonArray>());
  st["clock"]["synced"] = clockSynced();
}

// ------------------------------------------------------------------ activations (call with the lock held)
static void record(Person *p, const Act &a) {
  if (!p) return;                                  // an app that never said who it is
  memmove(&p->acts[1], &p->acts[0], sizeof(Act) * (MAX_ACTS - 1));
  p->acts[0] = a;
  p->acts[0].atMs = millis();
  if (p->actCount < MAX_ACTS) p->actCount++;
  p->total++;
  peopleChanged = true;
}
static void recordAutomation(Person *p, const char *op, const char *name, int8_t enabled) {
  Act a{};
  a.kind = 1; a.level = -1; a.enabled = enabled;
  strlcpy(a.op, op, sizeof a.op);
  strlcpy(a.name, name, sizeof a.name);
  record(p, a);
}

// ------------------------------------------------------------------ messages from an app (AsyncTCP task)
static void identify(uint32_t cid, JsonVariantConst m) {
  char name[49], device[25], key[33];
  copyClean(name, sizeof name, m["name"] | "");
  copyClean(device, sizeof device, m["device"] | "");
  copyClean(key, sizeof key, m["key"] | "");
  if (!*device) strlcpy(device, "Unknown device", sizeof device);
  Lock l;
  Person *p = personFor(cid);
  // the same browser reconnecting takes over its old place; failing that, the same name and device that had left
  if (!p && *key) for (auto &x : people) if (x.used && !strcmp(x.key, key)) { p = &x; break; }
  if (!p) for (auto &x : people) if (x.used && !x.online && !strcmp(x.name, name) && !strcmp(x.device, device)) { p = &x; break; }
  if (p && !p->online) p->sinceMs = millis();
  if (!p) {
    for (auto &x : people) if (!x.used) { p = &x; break; }
    if (!p) for (auto &x : people) if (!x.online && (!p || x.seenMs < p->seenMs)) p = &x;   // forget the longest gone
    if (!p) return;                                                                       // 8 people online: not listed
    *p = Person{};
    p->sinceMs = millis();
  }
  p->used = true; p->online = true; p->cid = cid;
  strlcpy(p->name, name, sizeof p->name);
  strlcpy(p->device, device, sizeof p->device);
  if (*key) strlcpy(p->key, key, sizeof p->key);
  p->seenMs = p->heardMs = millis();
  peopleChanged = true;
  Serial.printf("[here] %s (%s)\n", *name ? name : "Unnamed", device);

  // a node without internet learns the time from the phone
  double t = m["time"] | 0.0;
  if (!clockSynced() && t > 1.7e12) {
    timeval tv = {(time_t)(t / 1000), 0};
    settimeofday(&tv, nullptr);
    Serial.println("[clock] set from the app");
  }
  if (m["tz_min"].is<int>()) {
    int z = m["tz_min"].as<int>();
    if (z >= -720 && z <= 840 && z != tzMin) { tzMin = z; applyTz(); tzDirty = true; }
  }
}

static void automation(uint32_t cid, JsonVariantConst m, JsonObject ack) {
  const char *op = m["op"] | "";
  Lock l;
  Person *who = personFor(cid);
  const char *by = (who && *who->name) ? who->name : "Someone";

  if (!strcmp(op, "add")) {
    JsonVariantConst a = m["automation"], w = a["when"], t = a["then"];
    Rule r{};
    if (w["at"].is<const char *>()) {
      const char *s = w["at"];
      if (strlen(s) != 5 || s[2] != ':' || !isdigit(s[0]) || !isdigit(s[1]) || !isdigit(s[3]) || !isdigit(s[4])) { ack["ok"] = false; ack["error"] = "Time must be HH:MM"; return; }
      int h = (s[0] - '0') * 10 + (s[1] - '0'), mi = (s[3] - '0') * 10 + (s[4] - '0');
      if (h > 23 || mi > 59) { ack["ok"] = false; ack["error"] = "Time must be HH:MM"; return; }
      r.when = WHEN_AT; r.atMin = h * 60 + mi;
    } else if (w["above_c"].is<float>() || w["below_c"].is<float>()) {
      if (!autoHasTemperature()) { ack["ok"] = false; ack["error"] = "This board has no temperature sensor"; return; }
      bool above = w["above_c"].is<float>();
      float v = above ? w["above_c"].as<float>() : w["below_c"].as<float>();
      if (v < 0 || v > 50) { ack["ok"] = false; ack["error"] = "Temperature must be 0-50 °C"; return; }
      r.when = above ? WHEN_ABOVE : WHEN_BELOW; r.temp = roundf(v * 2) / 2;
    } else { ack["ok"] = false; ack["error"] = "Say when: a time (\"at\") or a temperature (\"above_c\" / \"below_c\")"; return; }

    const char *out = t["output"] | "";
    const char *outName = autoOutputName(out);
    if (!outName) { ack["ok"] = false; ack["error"] = String("no output \"") + out + "\""; return; }
    if (!t["on"].is<bool>()) { ack["ok"] = false; ack["error"] = "Say whether to switch it on or off"; return; }

    Rule *slot = nullptr;
    for (auto &x : rules) if (!x.used) { slot = &x; break; }
    if (!slot) { ack["ok"] = false; ack["error"] = "The node holds 8 automations; remove one first"; return; }

    r.used = true; r.enabled = true; r.armed = true; r.lastKey = -1;
    r.on = t["on"].as<bool>();
    r.id = ++ruleSeq;
    strlcpy(r.output, out, sizeof r.output);
    strlcpy(r.by, by, sizeof r.by);
    copyClean(r.name, sizeof r.name, a["name"] | "");
    if (!*r.name) {
      char when[24];
      if (r.when == WHEN_AT) snprintf(when, sizeof when, "at %02u:%02u", r.atMin / 60, r.atMin % 60);
      else snprintf(when, sizeof when, "%s %.1f °C", r.when == WHEN_ABOVE ? "above" : "below", r.temp);
      snprintf(r.name, sizeof r.name, "%s %s %s", outName, r.on ? "on" : "off", when);
    }
    r.createdEpoch = nowEpoch(); r.createdMs = millis();
    *slot = r;
    rulesDirty = true;
    queueChange("add", r.id, by);
    recordAutomation(who, "add", r.name, -1);
    Serial.printf("[auto] added by %s: %s\n", by, r.name);
    char id[8]; snprintf(id, sizeof id, "a%u", r.id);
    ack["ok"] = true; ack["id"] = id;
    return;
  }

  Rule *r = ruleFor(m["id"] | "");
  if (!r) { ack["ok"] = false; ack["error"] = "no such automation"; return; }
  if (!strcmp(op, "remove")) {
    queueChange("remove", r->id, by, r->name);
    recordAutomation(who, "remove", r->name, -1);
    Serial.printf("[auto] removed by %s: %s\n", by, r->name);
    *r = Rule{};
    rulesDirty = true;
    ack["ok"] = true;
  } else if (!strcmp(op, "enable")) {
    if (!m["enabled"].is<bool>()) { ack["ok"] = false; ack["error"] = "send \"enabled\": true or false"; return; }
    r->enabled = m["enabled"].as<bool>();
    if (r->enabled) r->armed = true;
    rulesDirty = true;
    queueChange("enable", r->id, by, "", r->enabled);
    recordAutomation(who, "enable", r->name, r->enabled);
    ack["ok"] = true;
  } else {
    ack["ok"] = false; ack["error"] = "unknown op";
  }
}

// true when the message was ours; `out` is then the reply to the sender (null: nothing to send)
static bool handle(AsyncWebSocketClient *client, const char *type, JsonVariantConst in, JsonDocument &out) {
  if (!strcmp(type, "identify")) { identify(client->id(), in); return true; }
  if (!strcmp(type, "automation")) {
    out["type"] = "ack"; out["req"] = in["req"];
    automation(client->id(), in, out.as<JsonObject>());
    return true;
  }
  return false;
}

// the sketch calls this after an app's "set" succeeded (level: the new level for a dimmer change, else -1)
static void recordOutput(uint32_t cid, const char *output, bool on, int level) {
  Lock l;
  Act a{};
  a.kind = 0; a.on = on; a.level = (int8_t)level; a.enabled = -1;
  strlcpy(a.output, output, sizeof a.output);
  record(personFor(cid), a);
}

// the sketch calls this after an app's "appliance" message succeeded (op: add, update or remove)
static void recordAppliance(uint32_t cid, const char *op, const char *name) {
  Lock l;
  Act a{};
  a.kind = 2; a.level = -1; a.enabled = -1;
  strlcpy(a.op, op, sizeof a.op);
  strlcpy(a.name, name, sizeof a.name);
  record(personFor(cid), a);
}

// an output was removed: an automation can't switch what isn't there
static void removeRulesFor(const char *output) {
  Lock l;
  for (auto &r : rules) {
    if (!r.used || strcmp(r.output, output)) continue;
    queueChange("remove", r.id, "", r.name);
    Serial.printf("[auto] removed with its output: %s\n", r.name);
    r = Rule{};
    rulesDirty = true;
  }
}

// the name this connection gave in "identify", or "Someone"
static void nameOf(uint32_t cid, char *out, size_t n) {
  Lock l;
  Person *p = personFor(cid);
  strlcpy(out, (p && *p->name) ? p->name : "Someone", n);
}

static void heard(uint32_t cid) {
  Lock l;
  if (Person *p = personFor(cid)) p->heardMs = millis();
}
static void leave(uint32_t cid) {
  Lock l;
  Person *p = personFor(cid);
  if (p && p->online) { p->online = false; p->seenMs = millis(); peopleChanged = true; }
}

// ------------------------------------------------------------------ setup and loop (Arduino task)
static void begin() {
  mux = xSemaphoreCreateRecursiveMutex();
  store.begin("homenode", false);
  if (store.isKey("tz")) { tzMin = store.getInt("tz", 0); applyTz(); }
  loadRules();
}

static void loop() {
  static uint32_t lastTick = 0;
  uint32_t now = millis();

  // internet time, once the board is on a network that has internet (an access point has none)
  if (!ntpStarted && WiFi.getMode() == WIFI_STA && WiFi.status() == WL_CONNECTED) {
    configTzTime(tzStr, "pool.ntp.org", "time.google.com");
    ntpStarted = true;
  }

  if (now - lastTick >= 1000) {
    lastTick = now;
    struct { char output[16]; bool on; uint16_t id; } fire[MAX_RULES];
    int fires = 0;
    uint32_t silent[MAX_PEOPLE];
    int silentCount = 0;
    {
      Lock l;
      // run the rules
      struct tm lt;
      bool timeOk = false;
      if (clockSynced()) { time_t t = time(nullptr); localtime_r(&t, &lt); timeOk = true; }
      float temp = autoTemperature();
      for (auto &r : rules) {
        if (!r.used || !r.enabled) continue;
        bool go = false;
        if (r.when == WHEN_AT) {
          if (!timeOk) continue;
          int minute = lt.tm_hour * 60 + lt.tm_min, key = lt.tm_yday * 1440 + minute;
          if (minute == r.atMin && r.lastKey != key) { r.lastKey = key; go = true; }
        } else if (!isnan(temp)) {
          bool above = r.when == WHEN_ABOVE;
          bool past = above ? temp > r.temp : temp < r.temp;
          bool back = above ? temp < r.temp - 0.5f : temp > r.temp + 0.5f;
          if (past && r.armed) { r.armed = false; go = true; }
          else if (back) r.armed = true;
        }
        if (go) {
          r.lastRunEpoch = nowEpoch(); r.lastRunMs = millis() | 1;
          strlcpy(fire[fires].output, r.output, sizeof fire[fires].output);
          fire[fires].on = r.on; fire[fires].id = r.id; fires++;
          Serial.printf("[auto] ran: %s\n", r.name);
        }
      }
      // phones that went quiet (asleep, out of Wi-Fi) without closing
      for (auto &p : people) if (p.used && p.online && now - p.heardMs > SILENT_MS) silent[silentCount++] = p.cid;
      // flash
      if (rulesDirty) { rulesDirty = false; saveRules(); }
      if (tzDirty) { tzDirty = false; store.putInt("tz", tzMin); }
    }
    for (int i = 0; i < fires; i++) {
      autoSwitch(fire[i].output, fire[i].on, fire[i].id);
      Lock l;
      queueChange("ran", fire[i].id);
    }
    for (int i = 0; i < silentCount; i++) { ws.close(silent[i]); leave(silent[i]); }
  }

  // tell every app (outside the lock: the WebSocket library has its own)
  Change out[sizeof pending / sizeof pending[0]];
  uint8_t n;
  bool sendPeople;
  {
    Lock l;
    n = pendingCount;
    memcpy(out, pending, n * sizeof(Change));
    pendingCount = 0;
    sendPeople = peopleChanged;
    peopleChanged = false;
  }
  if (!ws.count()) return;
  for (uint8_t i = 0; i < n; i++) {
    JsonDocument doc;
    doc["type"] = "automations";
    writeRules(doc["automations"].to<JsonArray>());
    JsonObject c = doc["change"].to<JsonObject>();
    char id[8]; snprintf(id, sizeof id, "a%u", out[i].id);
    c["op"] = out[i].op; c["id"] = id;
    if (out[i].by[0]) c["by"] = out[i].by;
    if (out[i].name[0]) c["name"] = out[i].name;
    if (out[i].enabled >= 0) c["enabled"] = (bool)out[i].enabled;
    String s; serializeJson(doc, s);
    ws.textAll(s);
  }
  if (sendPeople) {
    JsonDocument doc;
    doc["type"] = "people";
    writePeople(doc["people"].to<JsonArray>());
    String s; serializeJson(doc, s);
    ws.textAll(s);
  }
}

}  // namespace pa
