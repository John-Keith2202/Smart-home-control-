# HomeNode S3: every room's lights, by app and by "Hey Nova"

The room node (`../home-node`) for the **IEEE Group 1 PCB** (ESP32-S3-WROOM-1-N8R8), with on-chip voice
control. The lights of every room can be switched four ways, and every open app stays in sync:

| How | What happens |
| --- | --- |
| App | the HomeNode app, served by the board at `http://homenode.local` (protocol: `../../docs/API.md`) |
| Voice | **"Hey Nova"**, then e.g. **"turn on the kitchen light"**. Recognised on the chip, no internet |
| BOOT button | toggles the living-room light (the PCB's relay) |
| Automations | rules added from the app, run by the board (`../home-node/people_automations.h`) |

## Why ESP-IDF and not the Arduino IDE

"Hey Nova" is one of Espressif's WakeNet10 wake words, which need esp-sr 2.5 or newer. The Arduino IDE's
esp32 core (3.3.x) ships esp-sr 2.4.6, whose only English wake word is "Hi ESP". So this firmware is built
with **ESP-IDF 5.5**, using the same Arduino core as a component plus **esp-sr 2.6.2**. The code is still
Arduino code (`setup()`/`loop()`, `Serial`, `WiFi`, ESP Async WebServer); only the build is different.

## Build and flash

One-time setup (already done on this machine: `~/esp/esp-idf-v5.5`):
```sh
git clone -b v5.5.5 --recursive https://github.com/espressif/esp-idf.git ~/esp/esp-idf-v5.5
~/esp/esp-idf-v5.5/install.sh esp32s3
```

Every time:
```sh
. ~/esp/esp-idf-v5.5/export.sh
cd IEEE/firmware/home-node-s3
cp main/secrets.example.h main/secrets.h     # once: your Wi-Fi name and password
idf.py build
idf.py -p /dev/ttyACM0 flash monitor         # Ctrl+] leaves the monitor
```
`flash` writes everything: bootloader, partition table, the firmware with the app inside it, and the
speech models (`build/srmodels/srmodels.bin`, "Hey Nova" + English commands) to the `model` partition at
`0x310000`. The first build downloads the components (`main/idf_component.yml`) and takes several minutes.

**Disconnect mains before plugging in USB.** If the port doesn't appear: hold BOOT, tap RESET, release BOOT.

After changing the web app (`IEEE/app`), pack it again, then build and flash:
`node IEEE/tools/bundle-app.mjs IEEE/firmware/home-node-s3/main/app_bundle.h`

## Talking to it

Say **"Hey Nova"**; the blue STATUS LED lights while it listens (about 6 s, and again after each command).
Then:

| Room | Say |
| --- | --- |
| Living room | "turn on / off the living room light" (or just "the light"), "the lamp", "the fan" |
| Dining room | "turn on / off the dining room light" |
| Kitchen | "turn on / off the kitchen light" |
| Garage | "turn on / off the garage light" |
| Hall | "turn on / off the stair lights" |
| Bedrooms | "turn on / off the bedroom one light" (two, three) |
| Bathroom | "turn on / off the bathroom light" |
| Everywhere | "turn on / off all the lights" (not the fan) |

The phrases come from `say` in `main/board.h`: rename a light there and the command follows. The app's
Voice block lists them all and shows what the board heard.

STATUS LED: steady = listening, quick flicker = command accepted, fast blinking = the speech engine didn't
start (see the serial monitor; usually the model partition wasn't flashed).

## Wiring

The PCB wires only the relay (GPIO 8, the living-room ceiling light), the microphone, the STATUS LED and
the BOOT button. The other lights go on free pads of the ESP32-S3 module (LED + resistor to GND, or a relay
module). Pins are in `main/board.h`, with `activeLow` for relay modules that switch on at LOW:

| Output | GPIO | | Output | GPIO |
| --- | --- | --- | --- | --- |
| Living: ceiling light | 8 (PCB relay) | | Garage light | 15 |
| Living: lamp (PWM dimmer) | 4 | | Hall: step lights | 16 |
| Living: fan | 5 | | Bedroom 1 | 17 |
| Dining: pendant | 6 | | Bedroom 2 | 18 |
| Kitchen: island lights | 7 | | Bedroom 3 | 9 |
| | | | Bathroom | 10 |

Free: 1, 2, 11, 12, 13, 14, 39, 41, 47, 48. Never use 0, 3, 45, 46 (strapping), 19/20 (USB), 26-37
(flash and PSRAM), 38/40/42 (microphone) or 21 (STATUS LED).
