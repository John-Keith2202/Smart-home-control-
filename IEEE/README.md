# HomeNode: control your home from an ESP32

A baseline for a home-environment controller: an ESP32 per room reads temperature and humidity and
switches lights, a fan and a dimmable lamp; a web app on your phone shows the room and controls it
live over Wi-Fi.

```
app/            the web app (plain HTML/CSS/JS, installable as a PWA; no build step)
firmware/       ESP32 Arduino sketch: Wi-Fi, sensor, relays, PWM, HTTP + WebSocket API
mock-esp/       a fake ESP32 in Node.js, so the app can be developed without hardware
docs/API.md     the protocol between app and node
docs/ARCHITECTURE.md   how the connection works, the options, and what to decide next
tools/sync-app.sh      copies app/ into the firmware's data/ folder for upload
```

## Try it without hardware

```sh
node mock-esp/server.mjs          # Node 18+, no npm install needed
# open http://localhost:8080
```

The mock speaks exactly the same protocol as the firmware. `LATENCY_MS=120 node mock-esp/server.mjs`
simulates a slower network; stop the mock while the app is open to see the offline and reconnect states.

## Put it on an ESP32

1. **Arduino IDE 2**, Boards Manager: install **esp32 by Espressif** (version 3.x). Board: *ESP32 Dev Module*.
2. Library Manager: install **ESP Async WebServer** and **Async TCP** (both by ESP32Async),
   **ArduinoJson** (v7). For a real DHT22 also **DHT sensor library** and **Adafruit Unified Sensor**.
3. `cp firmware/home-node/secrets.example.h firmware/home-node/secrets.h` and fill in your Wi-Fi.
4. Edit `firmware/home-node/config.h`: pins, relay polarity, `SENSOR_TYPE` (`SENSOR_SIMULATED` works on
   a bare board).
5. Upload the sketch.
6. `./tools/sync-app.sh`, then upload the `data/` folder to LittleFS (the *arduino-littlefs-upload*
   plugin: Ctrl+Shift+P → "Upload LittleFS to Pico/ESP8266/ESP32").
7. Open the serial monitor at 115200 to see the node's address, then open `http://homenode.local` or that IP
   on your phone. Add it to the home screen to use it like an app.

### Default wiring

| Part | GPIO | Notes |
| --- | --- | --- |
| DHT22 data | 4 | 10 kΩ pull-up to 3.3 V if your module has none |
| Relay: ceiling light | 26 | active-low by default (`RELAY_ACTIVE_LOW`) |
| Relay: fan | 27 | |
| Desk lamp (PWM) | 25 | through a MOSFET or LED driver, never straight from the pin |

Mains wiring through relays is dangerous: use proper relay modules and enclosures, and test with
low-voltage loads (LEDs, a 12 V fan) first.

## Status

- App and mock: working and tested together (controls, live readings, history chart, reconnects).
- Firmware: written against the same protocol but **not yet compiled or run on a board**. Expect to
  fix small things the first time it's flashed.
