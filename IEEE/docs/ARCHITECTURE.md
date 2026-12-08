# How the app and the ESP talk: brainstorm

This is a working document. The baseline below is built and running. The options after it are for us
to choose from as we add features.

## 1. The baseline we built

```
 Phone / laptop browser                         ESP32 "HomeNode" (one per room)
 ┌──────────────────────┐   same Wi-Fi (LAN)    ┌───────────────────────────────┐
 │  HomeNode web app    │ ── GET  /  ─────────▶ │ serves the app from LittleFS  │
 │  (HTML/CSS/JS, PWA)  │ ── GET  /api/state ─▶ │ AsyncWebServer :80            │
 │                      │ ── GET  /api/history▶ │  ├ ring buffer: 1 h of samples│
 │                      │ ◀═ WebSocket /ws ══▶  │  ├ DHT22 (or simulated)       │
 │                      │   hello/state/        │  ├ relays: light, fan         │
 │                      │   telemetry/sample    │  └ PWM: desk lamp dimmer      │
 │                      │   set/ack, ping/pong  │ mDNS: homenode.local          │
 └──────────────────────┘                       └───────────────────────────────┘
```

**The ESP is the server and the source of truth.** The app holds no state of its own beyond the
address it saved. That keeps two phones in sync: when one switches the fan, the node tells every
connected app.

Why this shape for a first version:

- **No extra hardware or accounts.** No broker, no cloud, no Raspberry Pi. It works with the router off
  the internet, and even with no router at all (the node falls back to its own access point at
  `192.168.4.1`).
- **The node serves the app.** The phone opens `http://homenode.local` and gets the app and the API
  from the same place. That avoids two browser problems (CORS and mixed content, see 4.3).
- **WebSocket for push, HTTP for simple reads.** The socket gives instant updates and a 20–50 ms round
  trip; plain HTTP keeps the API easy to test with `curl` and is the fallback when the socket is down.
- **Every command is confirmed.** The app shows the change at once, the node answers with `ack`, and if
  no answer comes in 4 s the app rolls the switch back and says so. You can see each round trip in
  the Activity panel.

The full message list is in [API.md](API.md).

### The same app on the voice-light PCB

The IEEE Group 1 board speaks this protocol too (`IEEE Group 1/firmware/voice_light_app`). Its lamp
has three masters: voice (ESP-SR, on the chip), the BOOT button and the app. The rule that keeps them
from fighting is the one above: **the board holds the truth and tells everyone.** Each change carries
who made it (`by: voice | button | app`), so every open app shows "On by voice, 19:16" and logs it.
Voice never depends on Wi-Fi: recognition and switching happen on the chip, and the app only hears
about it afterwards.

```
  "Hi ESP, lights on" ──▶ ESP-SR task ─┐
  BOOT button ─────────▶ loop()   ─────┼─▶ setLamp() ─▶ relay GPIO 8
  phone (WebSocket set) ▶ AsyncTCP ────┘        │
                                                └─▶ event queue ─▶ loop() ─▶ "state" + change.by ─▶ every open app
```

The app is compiled into the firmware (`app_bundle.h`, 85 KB packed) instead of a filesystem image,
because this board's flash also holds the 3.9 MB speech model in a partition of the same type: one
upload, nothing to overwrite by mistake.

## 2. Ways to connect, compared

| Option | How it works | Good for | Costs |
| --- | --- | --- | --- |
| **A. Local HTTP polling** | App asks `/api/state` every few seconds | Simplest possible code | Slow updates, wasted requests, no push |
| **B. Local WebSocket** (built) | Persistent socket on the LAN | Instant updates, low latency, no infrastructure | Only works on the same network |
| **C. MQTT via a broker** | Node and app both talk to a broker (Mosquitto on a Pi, or a hosted one like HiveMQ / EMQX). App uses MQTT over WebSockets | Many nodes, rules and automations, remote access through a hosted broker, Home Assistant integration | One more moving part; needs a broker running 24/7; TLS on the ESP costs memory |
| **D. Cloud database** | Node writes to Firebase Realtime DB / Supabase; app reads the same database | Control from anywhere, user accounts, history kept for months | Internet required for everything, vendor account, latency 100–500 ms, security rules to get right |
| **E. Bluetooth LE** | Phone talks straight to the ESP32's BLE | Setup without Wi-Fi, very close range | Range is one room; Web Bluetooth only in Chrome/Android; no iPhone browser support |
| **F. ESP-NOW** | ESP-to-ESP radio, no router | Battery sensors talking to one hub node | Not for phones; a hub still needs one of A–D for the app |

### What I'd recommend as we grow

1. **Now:** B, as built. One node, local control, learn the protocol.
2. **More rooms:** keep B for each node and let the app hold a list of nodes (a room switcher in the
   sidebar). Or move to **C** with a small broker on a Raspberry Pi; the message shapes in API.md map
   straight onto topics:
   `homenode/<node-id>/state` (retained), `…/telemetry`, `…/set/<output>`, `…/ack`.
3. **Control from outside the house:** C with a hosted broker over TLS, or D. Don't open a port on the
   router to the ESP: it has no real authentication yet.
4. **Battery sensors** (door contacts, outdoor temperature): F into a hub node, the hub speaks B or C.

## 3. Things to decide together

- **Which board and parts do we have?** ESP32 DevKit, ESP32-S3, or ESP8266? (The firmware targets
  ESP32; ESP8266 would need a few changes.) Which sensor and how many relays?
- **Local only, or from anywhere?** This decides between staying on B and adding C or D.
- **One room or many?** Many rooms pushes towards MQTT and a room switcher in the app.
- **Web app or native app?** The web app installs to the home screen already (PWA). Flutter or React
  Native would add notifications and BLE on iPhone, at the cost of app-store builds.
- **Automations on the node or in the app?** Example: "fan on above 26 °C". On the node it works
  with the phone off; in the app it is easier to edit.

## 4. Problems we will hit, and the plan for each

### 4.1 Finding the node
- `homenode.local` (mDNS) works on most laptops and iPhones. Android support depends on the version and
  browser; if it fails, use the IP.
- Reserve the node's IP in the router (DHCP reservation) so it never changes.
- The node prints its IP on the serial monitor at boot.

### 4.2 Getting it on the Wi-Fi
- Baseline: credentials in `secrets.h`, compiled in. If it can't join, the node opens its own network
  `HomeNode-Setup` and the app works at `http://192.168.4.1`.
- Next: a setup page on that fallback network (a WiFiManager-style captive portal) so nobody recompiles
  to change Wi-Fi. Or BLE provisioning (option E) from a native app.

### 4.3 Browser rules
- **Mixed content:** a page served over `https` (for example, if we host the app on Vercel) is blocked
  from calling `http://` or `ws://` addresses. That is why the node serves the app itself. A hosted
  https app only works with option C over `wss://` or option D.
- **CORS:** the node sends `Access-Control-Allow-Origin: *`, so the mock or a laptop dev server can call
  a real node during development.

### 4.4 Security
- Baseline: anyone on the Wi-Fi can switch things. Acceptable on a home network for a prototype.
- Next steps, in order: a shared token the app sends with every request and in the WebSocket URL;
  then pairing (the node shows a code on the serial monitor or an OLED); TLS only through a broker or
  cloud, since HTTPS on the ESP itself is slow and fiddly.

### 4.5 Reliability
- The app reconnects with back-off (1 s up to 10 s) and marks data as stale after 8 s of silence.
- The node keeps outputs as they were if Wi-Fi drops. Next: save output states to flash (Preferences)
  so a power cut doesn't turn everything off, and a hardware watchdog.
- The async web server runs on its own task; with more features, move hardware changes onto a queue
  that `loop()` drains, so the two tasks never touch the same output at once.

## 5. Feature ideas to pick from next

- Schedules ("lights off at 23:30") stored on the node, with NTP for the clock
- Automations: fan on above the comfort limit, with hysteresis
- More sensors: light level (LDR/BH1750), motion (PIR), air quality (MQ-135 / SGP30), door contact
- Several rooms: a room switcher and one connection per node, or MQTT
- Humidity chart and longer history (a day, kept on a Pi or in the cloud)
- Notifications when the room is too hot or a node goes offline
- OTA firmware updates from the app
- Energy estimate per output (on-time × rated watts)
