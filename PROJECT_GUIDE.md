# ES-Wagen Homes / HomeNode: the whole project, folder by folder

This is the story of the project: how it grew from a one-word voice experiment into a house you control by
app and by voice, in English and Luganda. It covers what each folder holds, how the folders depend on each
other, how to wire and flash every board, and how to test each part. Start here, then follow the links into
each folder's own README for the fine detail.

---

## 1. The story in one page

1. **Learning keyword spotting (`1/`).** The team trained a tiny neural network on a laptop to hear a few
   words, and ran it on an ESP32 with a $3 microphone. This taught the core ideas used everywhere after:
   features, augmentation, int8 models, `_silence_` and `_unknown_`.
2. **Using Espressif's own speech engine (`group/voice_lights`).** Instead of training everything ourselves,
   esp-sr gives a wake word ("Hey Nova") and an English command recogniser (MultiNet) on the chip. A
   breadboard ESP32-S3 with a relay, an 8×8 LED matrix face and a buzzer proved it works offline.
3. **Our own PCB (`IEEE Group 1/`).** The IEEE Group 1 board was designed in KiCad. It has mains in, a 5 V
   supply, an ESP32-S3 module, a microphone header and a relay that switches a 230 V lamp. Its first firmware
   (`voice_light`) switches that lamp by voice ("Hi ESP") and the BOOT button. `voice_light_app` added Wi-Fi
   and the phone app.
4. **The app and the house (`IEEE/app`, `IEEE/mock-esp`).** A web app draws the whole two-storey house; you
   fly into a room and switch its lights. A Node.js mock pretends to be the board, so the app can be built
   without hardware. A protocol (`IEEE/docs/API.md`) keeps app, mock and every firmware speaking the same
   language.
5. **One board for the whole house (`IEEE/firmware/home-node-s3`).** The PCB's ESP32-S3 now drives every
   room's lights, serves the app, runs automations, shows a face on the matrix, reads a temperature sensor and
   answers to "Hey Nova" in English.
6. **Luganda (`IEEE/tools/luganda`, `IEEE/tools/luganda-kws`, `IEEE/firmware/home-node-s3-tflite`).**
   Spelling Luganda as English sounds didn't work on the chip, so we trained our own Luganda command model and
   run it with TensorFlow Lite Micro after "Hey Nova". Full story: **[IEEE/docs/LUGANDA_VOICE.md](IEEE/docs/LUGANDA_VOICE.md)**.
7. **Shipping it.** The app is published to GitHub Pages on every push to `main`, can be wrapped as an
   Android app (`IEEE/android`), and signs people in with Firebase.

```
                              ┌──────────────── IEEE/docs/API.md (the protocol) ────────────────┐
                              │                                                                  │
  IEEE/app (web app) ◄── served by ──┬── IEEE/mock-esp/server.mjs   (laptop, no hardware)        │
     │   ▲                           ├── IEEE/firmware/home-node     (classic ESP32, Arduino)    │
     │   │ bundle-app.mjs            ├── IEEE/firmware/home-node-s3  (the PCB, English voice)    │
     │   └── app_bundle.h ───────────├── IEEE/firmware/home-node-s3-tflite (the PCB, Luganda)    │
     │                               └── IEEE Group 1/firmware/voice_light_app (one lamp)        │
     ├── IEEE/android (Capacitor wrapper)                                                         │
     └── GitHub Pages (.github/workflows/pages.yml)                                               │
                                                                                                  │
  IEEE/tools/luganda/phrases.txt ──► luganda-kws (train) ──► kws_model.h ──► home-node-s3-tflite ─┘
  IEEE Group 1/the layout (KiCad) ──► the PCB every S3 firmware runs on
```

---

## 2. The folders

### `1/`: keyword spotting from scratch (learning project)

| File | What it does |
| --- | --- |
| `scripts/record_samples.py` | records one-second clips per keyword with the PC microphone into `data/<keyword>/` |
| `scripts/check_dataset.py` | checks `data/` before training: clips per class (50 minimum, 200 good), bad files |
| `scripts/kws_common.py` | shared settings and the log-mel feature code (49 frames × 40 bands per second) |
| `scripts/train.py` | trains a small CNN, quantises it to int8, writes `firmware/esp32_kws/model_data.h` and `model_settings.h` |
| `scripts/test_features.py` | checks the C++ features (`audio_features.h`) match the Python ones; if they don't, the model is blind on the chip |
| `firmware/esp32_kws/esp32_kws.ino` | Arduino sketch: INMP441 → features every 250 ms → TFLite Micro → a word when the last 3 results average > 80 % |
| `DOS_AND_DONTS.md` | what to do when collecting voice data, and why. Worth reading before recording anything for Luganda too |

Plays with: nothing at runtime. Its ideas went into `IEEE/tools/luganda-kws`.

### `group/voice_lights/`: the esp-sr breadboard prototype (ESP-IDF, C)

"Hey Nova", then "lights on". It has a relay, a MAX7219 matrix face with animations, a buzzer and settings
kept in flash. `main/voice.c` maps phrases to commands (see `See me.md` to add one). It uses **its own
breadboard pins**, which differ from the PCB's (section 4). Plays with: nothing else. It is where the matrix
faces and the "Hey Nova" flow came from before they moved into `home-node-s3`.

### `IEEE Group 1/`: the PCB and its first firmware

| Path | What |
| --- | --- |
| `the layout/voice_light.kicad_pro` / `.kicad_sch` / `.kicad_pcb` | the KiCad project. Schematic sheets in `schematic/`: `mains_power`, `mcu_usb`, `microphone`, `relay_output` |
| `the layout/flat/` | the same design flattened onto one sheet, plus a PDF |
| `the layout/fabrication/` | Gerbers, drill files, `voice_light-positions.csv` (pick-and-place): what you send to the fab |
| `the layout/voice_light_BOM.csv` | the bill of materials (summarised in section 4) |
| `the layout/voice_light_schematic.pdf`, `voice_light_complete.pdf`, `voice_light_gerbers.zip` | for reviewers without KiCad |
| `firmware/voice_light/` | Arduino sketch: "Hi ESP" → "turn on the light" → relay. The proven, simplest firmware |
| `firmware/binaries/` | ready-made images of it, and `flash.sh` / `flash.bat` |
| `firmware/voice_light_app/` | the same plus Wi-Fi and the HomeNode app (`app_bundle.h`, from `IEEE/tools/bundle-app.mjs`) |

`_restore_backup_*` folders are KiCad's automatic backups; ignore them.

### `IEEE/`: the product

| Path | What | Talks to |
| --- | --- | --- |
| `app/` | the web app: plain HTML/CSS/JS, no build step, installable as a PWA. `js/house.js` + `exterior.js` draw the house, `rooms.js` the rooms, `scene.js` the camera flights, `intent.js` understands typed commands, `app.js` is the glue and the WebSocket client, `auth.js` Firebase sign-in, `weather.js` Open-Meteo | any node over `/api/*` and `/ws` |
| `mock-esp/server.mjs` | a fake board in Node.js (no `npm install`). Same protocol, a whole house of outputs, profiles `home` and `voice-light`, `POST /api/mock/voice` to act out "Hey Nova" | serves `app/` |
| `docs/API.md` | **the contract**: the state object, HTTP endpoints, WebSocket messages | everyone |
| `docs/ARCHITECTURE.md` | why the board is the server and the source of truth; options for growing (MQTT, cloud, BLE) | |
| `docs/ROADMAP.md` | phases of the whole-house + accounts work, each with its checks | |
| `docs/FIREBASE.md`, `firebase/` | setting up sign-in; Firestore rules (each user reads only their own profile) | `app/js/auth.js` |
| `docs/LUGANDA_VOICE.md` | the Luganda model, its data and training | |
| `firmware/home-node/` | the original room node for a **classic ESP32** (Arduino): DHT22, relays, PWM. Serves the app from LittleFS | `app/` via `tools/sync-app.sh` |
| `firmware/home-node-s3/` | **the PCB, whole house, English voice** (ESP-IDF 5.5 + Arduino as a component + esp-sr 2.6) | `app/` via `bundle-app.mjs` |
| `firmware/home-node-s3-tflite/` | **the PCB, whole house, Luganda voice** (the same + TFLite Micro + our model) | `kws_model.h` from `tools/luganda-kws` |
| `tools/bundle-app.mjs` | packs `app/` into a gzipped C header so the firmware serves it from flash | all S3 firmwares, `voice_light_app` |
| `tools/sync-app.sh` | copies `app/` into `firmware/home-node/data/` for a LittleFS upload | `home-node` |
| `tools/test-commands.mjs` | checks the app and the firmware agree (section 6) | reads `board.h`, `main.cpp`, the mock and the app |
| `tools/luganda/` | option A: Luganda → English phonemes; **`phrases.txt`**, the phrase table everything uses; laptop and board hit-rate tests | firmware `luganda.h` |
| `tools/luganda-kws/` | option B: TTS, recording, data prep and training of the Luganda model; **`enroll.py` teaches it a new person's voice** (record through the board → fine-tune → flash) | firmware `kws_model.h` |
| `tools/cars/`, `render-cars.sh`, `render-garage.sh` | Blender scripts that render the cars and garage pictures used in the app | `app/img/`, `app/js/rooms.js` |
| `android/` | Capacitor project wrapping the app as an Android app (`com.eswagen.homes`) | `app/` |

### Repository root

| Path | What |
| --- | --- |
| `.github/workflows/pages.yml` | publishes `IEEE/app` to GitHub Pages on every push to `main` that touches it |
| `.gitignore` (+ `IEEE/.gitignore`, `1/.gitignore`) | keeps out secrets (`secrets.h`, `.env`), virtual environments, build output, **voice recordings** (`*.wav`, `clips/`) and the Luganda training data |
| `.claude-flow/`, `.swarm/` | local state of the AI tooling used during development; not part of the product |
| `psuedo.py` | a small Python exercise (multiplication by repeated addition); unrelated to the product |

---

## 3. How the sections work together

### Rule 1: the board holds the truth and tells everyone

Every change, wherever it comes from, goes through the board. The board then pushes the new state to every
open app:

```
  "Hey Nova, koleeza ettaala mu ffumbiro" ─► voice task ─┐
  BOOT button ───────────────────────────► loop()  ──────┤
  phone: WebSocket {"type":"set",…} ─────► AsyncTCP ─────┼─► setOutput() ─► GPIO ─► the light
  automation (time or temperature) ──────► loop()  ──────┘        │
                                                                  └─► "state" + change.by (voice/button/app/auto) ─► every app
```
So two phones never disagree, and voice works with Wi-Fi down: the app hears about it afterwards.

### Rule 2: one protocol, many implementations

`IEEE/docs/API.md` is implemented four times: the mock, `home-node`, `home-node-s3(-tflite)` and
`voice_light_app`. The app adapts to whatever the board reports (`/api/state` lists its outputs, rooms and
features). So when you add a feature:

1. write it into `docs/API.md`,
2. build it in the mock and the app, and test it without hardware,
3. port it to the firmware(s),
4. run `node IEEE/tools/test-commands.mjs`.

### Rule 3: one source for each fact

| Fact | Lives in | Copied into (regenerate, never hand-edit) |
| --- | --- | --- |
| the web app | `IEEE/app/` | `main/app_bundle.h` of every S3 firmware and `voice_light_app` (`bundle-app.mjs`); `home-node/data/` (`sync-app.sh`); GitHub Pages; Android |
| outputs, pins, rooms, English phrases | `firmware/home-node-s3*/main/board.h` | read by `test-commands.mjs`, reported to the app at runtime |
| Luganda phrases | `IEEE/tools/luganda/phrases.txt` | `main/luganda.h` (`luganda.py esp`), the model's classes (`phrases.py` → `train.py` → `kws_model.h`) |
| the Luganda model | `IEEE/tools/luganda-kws/train.py` + `data/` | `home-node-s3-tflite/main/kws_model.h` |

After changing the app: `node IEEE/tools/bundle-app.mjs IEEE/firmware/home-node-s3-tflite/main/app_bundle.h`
(and the same for `home-node-s3`), then rebuild and flash. A firmware with a stale bundle serves the old app.

---

## 4. Hardware and pinout

### The PCB (`IEEE Group 1/the layout`)

| Block | Parts (BOM refs) | What it does |
| --- | --- | --- |
| Mains in | J1 (L, N), F1 T2A (lamp), F2 T500mA (supply), RV1 MOV 300 VAC | fused, surge-clamped 230 V in |
| 5 V supply | PS1 HLK-5M05 (isolated 230 V → 5 V 1 A), C1 470 µF | powers everything from mains |
| USB | J4 USB-C, R8/R9 5.1 kΩ (CC), U3 USBLC6 (ESD), D1 SS14 (OR-ing VBUS onto 5 V) | programming and power from a laptop |
| 3.3 V | U2 AMS1117-3.3, C3/C5 | the ESP32 and the microphone |
| MCU | U1 ESP32-S3-WROOM-1-**N8R8** (8 MB flash, 8 MB octal PSRAM), SW1 RESET, SW2 BOOT, C7 (EN delay) | everything |
| Relay | Q1 AO3400A MOSFET (R3 10 kΩ gate pull-down keeps it off while booting), K1 SRD-05VDC 10 A, D2 flyback, D5 red "on" LED | switches the lamp on J2 |
| Microphone | J3 1×6 header → INMP441 module, C8/C9 decoupling | I2S audio |
| LEDs | D3 green power, D4 blue STATUS | |

> **Disconnect mains before plugging in USB.** The HLK module is isolated, but the board's mains side is live
> and nothing about USB debugging needs 230 V.

### ESP32-S3 pins: `home-node-s3` and `home-node-s3-tflite` (`main/board.h`)

On the PCB itself:

| GPIO | Function | PCB |
| --- | --- | --- |
| 38 | INMP441 SCK | J3 pin 5 |
| 40 | INMP441 WS | J3 pin 4 |
| 42 | INMP441 SD | J3 pin 3 |
| 8 | relay: living-room ceiling light, HIGH = on | Q1 → K1 |
| 21 | blue STATUS LED, HIGH = on | D4 |
| 0 | BOOT button, LOW when pressed: toggles the living-room light (hold 1 s: party mode) | SW2 |

Microphone module: VDD → **3.3 V (never 5 V)**, GND, L/R → GND.

On free pads of the module (an LED + resistor to GND, or a relay module; `activeLow` in `board.h` for relay
modules that switch on LOW):

| GPIO | Output id | What |
| --- | --- | --- |
| 4 | `lamp` | living room: colour-tone light |
| 5 | `fan` | living room: fan |
| 6 | `dining_light` | dining: pendant |
| 7 | `kitchen_light` | kitchen: island lights |
| 15 | `garage_light` | garage |
| 16 | `stair_lights` | hall: step lights |
| 17 | `bed1_light` | bedroom 1: bedside lamps |
| 18 | `bed2_light` | bedroom 2 |
| 9 | `bed3_light` | bedroom 3 |
| 10 | `bath_light` | bathroom |
| 1 / 2 / 14 | `rgb` | mood light, common-cathode RGB LED, each leg through 220 Ω, common to GND |
| – | `nook_light`, `nook_lamps`, `carport_light` | `NOT_WIRED`: work in the app, by voice and in automations, drive no pin |

Peripherals:

| Part | Pins on the part → ESP32-S3 |
| --- | --- |
| MAX7219 8×8 matrix | VCC 5 V (from USB) · GND · DIN → 11 · CLK → 12 · CS → 13. Garbage on the display: a 74HCT125 level shifter on DIN/CLK/CS |
| Active buzzer | + → 5 V; − → collector of an NPN (S8050/2N2222); base ← 1 kΩ ← **GPIO 47**; emitter → GND |
| DHT11 (or DHT22: `DHT_TYPE`) | + 3.3 V · data → **GPIO 41** with 10 kΩ to 3.3 V · − GND |
| LDR (optional) | an ADC1 pin 1–10 in `LIGHT_SENSOR_PIN` (default −1: none) |

**Never use:** 0, 3, 45, 46 (strapping pins), 19/20 (USB), 26–37 (flash and PSRAM), 38/40/42 (microphone),
21 (STATUS LED). Pins the app may offer for new appliances: `ADDABLE_PINS` in `board.h`
(4, 5, 6, 7, 9, 10, 15, 16, 17, 18, minus the ones in use). All grounds go together.

### Other boards' pinouts (don't mix them up)

| Board / firmware | Mic SCK / WS / SD | Relay | Others |
| --- | --- | --- | --- |
| PCB, `voice_light` | 38 / 40 / 42 | 8 | STATUS 21, BOOT 0 |
| breadboard, `group/voice_lights` | 5 / 6 / 4 | 7 | matrix DIN 11, CLK 12, **CS 10**; buzzer 21 |
| classic ESP32, `IEEE/firmware/home-node` | – | 26 light, 27 fan, 33, 13, 18, 19, 21, 22, 23, 32 | DHT22 4; LED strip PWM 25 (via a MOSFET); RGB 16/17/14 |
| ESP32, `1/firmware/esp32_kws` | 14 / 15 / 32 | – | on an S3, move SD off 32 (`kPinSd`) |

---

## 5. Flashing every board

Common to all: a USB-C data cable; the board appears as **`/dev/ttyACM0`** (Linux; `COMx` on Windows). Your
user must be in the `uucp` group on Arch (`dialout` on Debian/Ubuntu). **If no port appears: hold BOOT, tap
RESET, release BOOT** (download mode), then flash, then tap RESET.

### `home-node-s3-tflite` (the PCB, Luganda). The current demo firmware

```sh
. ~/esp/esp-idf-v5.5/export.sh                         # once per terminal (bash/zsh)
cd IEEE/firmware/home-node-s3-tflite
cp main/secrets.example.h main/secrets.h               # once: Wi-Fi name and password
idf.py build                                           # first build downloads components: several minutes
idf.py -p /dev/ttyACM0 flash monitor                   # FIRST time: full flash (its partition table differs)
idf.py -p /dev/ttyACM0 app-flash monitor               # afterwards, if only the code or the model changed
```
`Ctrl+]` leaves the monitor. Flash layout (8 MB): `nvs` 0x9000, `otadata` 0xE000, `app0` 0x10000 (3.5 MB,
holds the code, the web app and the Luganda model), `model` 0x390000 (esp-sr's WakeNet), `spiffs` 0x770000,
`coredump` 0x7F0000.

### `home-node-s3` (the PCB, English)

The same commands in `IEEE/firmware/home-node-s3`. Its `model` partition is at 0x310000 and holds WakeNet and
MultiNet. **Switching between this and the TFLite firmware always needs a full `flash`**: the partition tables
differ. Its app is **98 % full** (0xBB40 bytes free at the last build), so trim it before adding much more.

### `voice_light` (the PCB, one lamp, the proven one)

```sh
pip install esptool
cd "IEEE Group 1/firmware/binaries" && ./flash.sh /dev/ttyACM0     # everything in one image at 0x0
```
Or build with arduino-cli (settings in `voice_light/sketch.yaml`: ESP32S3 Dev Module, USB CDC on boot, 8 MB QIO,
**OPI PSRAM**) and write the speech model once:
`esptool --chip esp32s3 --port /dev/ttyACM0 write-flash 0x310000 binaries/srmodels.bin`.

### `voice_light_app` (the PCB, one lamp + the app)

`node IEEE/tools/bundle-app.mjs` (its default output is this sketch's `app_bundle.h`), copy
`secrets.example.h` to `secrets.h`, then build and upload like `voice_light`, plus `srmodels.bin` at 0x310000.

### `IEEE/firmware/home-node` (classic ESP32)

Arduino IDE 2, *ESP32 Dev Module*, libraries ESP Async WebServer, Async TCP, ArduinoJson 7 (+ DHT sensor
library). Copy `secrets.example.h` to `secrets.h`, upload, then `./IEEE/tools/sync-app.sh` and "Upload LittleFS".

### `group/voice_lights` (breadboard)

```sh
source ~/esp/esp-idf/export.sh && cd group/voice_lights && idf.py -p /dev/ttyACM0 flash monitor
```

### Opening a serial monitor without ESP-IDF

`idf.py -p /dev/ttyACM0 monitor` is best: it decodes crash backtraces. Alternatives at **115200** baud:
`python -m serial.tools.miniterm /dev/ttyACM0 115200`, `picocom -b 115200 /dev/ttyACM0`, or the Arduino IDE's
Serial Monitor. Only one program can hold the port: close the monitor before `luganda.py board-test` or
`record.py --board`.

---

## 6. Testing each section

| Section | Test | How | Passes when |
| --- | --- | --- | --- |
| App ↔ firmware agreement | `test-commands.mjs` | `node IEEE/tools/test-commands.mjs` | exit 0. It checks: every `board.h` output is drawn in its room, same kind as in the mock; rooms, fixture types, glyphs and matrix pictures exist on both sides; every phrase the board listens for, typed into the app, does what the board does; a table of typed commands on the mock's house |
| App, without hardware | the mock | `node IEEE/mock-esp/server.mjs`, open http://localhost:8080, switch things in two browsers | both browsers stay in sync. `LATENCY_MS=120` for a slow network; stop the mock to see offline and reconnect |
| Voice UI, without hardware | the mock | `curl -X POST localhost:8080/api/mock/voice -d '{"phrase":"turn on the reading lights"}'` | the screen edge glows, the phrase appears, the light switches |
| The API by hand | curl | `curl http://homenode.local/api/state`; `curl -X POST http://homenode.local/api/outputs/fan -d '{"on":true}'` | `{"ok":true,…}` and every open app updates |
| Luganda phrase table | `luganda.py phonemes` | `cd IEEE/tools/luganda && .venv/bin/python luganda.py phonemes` | every phrase prints |
| Luganda option A | saved clips | `.venv/bin/python luganda.py test --clips clips/synthetic-sw` | prints the hit rate (currently 72 %) |
| Luganda model | `train.py` report | see [LUGANDA_VOICE.md](IEEE/docs/LUGANDA_VOICE.md) §6–7 | commands ≥ 95 % right, false alarms ≤ 2 % |
| Luganda on the board | `board-test` | close the monitor; `luganda.py board-test --echo --rounds 3` | wake-word and command hit rates |
| A new person's voice | `enroll.py` | `cd IEEE/tools/luganda-kws && .venv/bin/python enroll.py --speaker <name>` (board on USB) | the report's per-speaker line for them is well above the "before training" hit rate it printed while recording |
| Boot of an S3 firmware | serial monitor | flash, watch the log | Wi-Fi joins and prints its IP; `[kws] Luganda command model: … 27 phrases` (TFLite); no `no models in the "model" partition`; the matrix scrolls `HEY NOVA` |
| PCB hardware | by hand | BOOT press → relay clicks and D5 lights; "Hey Nova" → D4 blue; `[mic] loudest` 20–60 % while talking | |
| `1/` features | `test_features.py` | after `train.py`: `cd 1 && .venv/bin/python scripts/test_features.py` (compiles the C++ with g++) | C++ and Python features match |
| `1/` data | `check_dataset.py` | `.venv/bin/python scripts/check_dataset.py` | no warnings about counts or formats |
| Web deploy | GitHub Actions | push to `main` touching `IEEE/app/**` | the "Deploy app to GitHub Pages" run is green |

**Current state of `test-commands.mjs`** (run on 2026-12-15): 343 passed, **5 failed**, 3 warnings.
- `lamp` is called "Colour-tone light" in `board.h` but "Surround lighting" in the app and the mock: rename
  one side.
- "connect to the internet", "what is your address" and "show your address": the board answers them, the
  app's typed-command box doesn't (`app/js/intent.js`).
- Warnings (fine): `lamp`, `dining_light` and `bed1_light` are switches on the board and dimmers in the mock.

Note: `test-commands.mjs` reads `firmware/home-node-s3`, not the TFLite copy. Keep the two `board.h` files in
step, or point `FW` at the TFLite folder when testing it.

---

## 7. Where to start, by role

- **App work:** `node IEEE/mock-esp/server.mjs`, edit `IEEE/app`, run `test-commands.mjs`, then bundle into
  the firmware.
- **Firmware work:** `IEEE/firmware/home-node-s3-tflite/main/board.h` (pins and outputs), `main.cpp` (the
  protocol, automations), `voice.h` (the voice pipeline), `matrix.h` (the faces).
- **Voice / Luganda:** [IEEE/docs/LUGANDA_VOICE.md](IEEE/docs/LUGANDA_VOICE.md). Teach it each person who will use it
  with `enroll.py --speaker <name>` (§8 there).
- **Hardware:** `IEEE Group 1/the layout` in a current KiCad (the board file is saved in format 20260206; older versions won't open it), BOM in `voice_light_BOM.csv`, Gerbers in
  `fabrication/`.
- **What's next:** `IEEE/docs/ROADMAP.md` (the node doesn't check accounts yet: anyone on the Wi-Fi can reach
  its API) and `IEEE/docs/ARCHITECTURE.md` §5.
