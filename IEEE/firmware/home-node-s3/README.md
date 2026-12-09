# HomeNode S3: every room's lights, by app and by "Hey Nova"

The room node (`../home-node`) for the **IEEE Group 1 PCB** (ESP32-S3-WROOM-1-N8R8), with on-chip voice
control. The lights of every room can be switched four ways, and every open app stays in sync:

| How | What happens |
| --- | --- |
| App | the HomeNode app, served by the board at `http://homenode.local` (protocol: `../../docs/API.md`) |
| Voice | **"Hey Nova"**, then e.g. **"turn on the kitchen light"**. Recognised on the chip, no internet |
| BOOT button | toggles the living-room light (the PCB's relay) |
| Automations | rules added from the app, run by the board (`../home-node/people_automations.h`) |

It speaks the whole app protocol (`../../docs/API.md`), the same as the PC mock: who's here, automations, the
**mood light** (the RGB LED, with a colour picker; every open app's background takes its colour) and the
**Appliances** screen (rename any output; add, configure and remove appliances, kept in flash).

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
| Living room | "turn on / off the mood light" (the RGB LED, in the colour the app last picked) |
| Added from the app | "turn on / off the &lt;its name&gt;", when the name is words only ("Desk lamp", not "Lamp 2") |
| Everywhere | "turn on / off all the lights" (not the fan, sockets or other appliances) |

The phrases come from `say` in `main/board.h`: rename a light there and the command follows. Renaming one of
those in the app keeps its phrase; an appliance added from the app answers to its name, and a new phrase works
a moment after it's saved (between two commands). The app's Voice block lists them all and shows what the board
heard.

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

### Microphone, display, RGB LED and buzzer

| Part | Pin on the part | Goes to |
| --- | --- | --- |
| INMP441 (header J3) | VDD / GND / SD / WS / SCK / L/R | 3.3 V (never 5 V) / GND / GPIO 42 / GPIO 40 / GPIO 38 / GND |
| MAX7219 8x8 matrix | VCC / GND / DIN / CLK / CS | 5 V (from USB, not the mains module) / GND / GPIO 11 / GPIO 12 / GPIO 13 |
| RGB LED, common cathode | R / G / B / common | GPIO 1 / GPIO 2 / GPIO 14, each through 220 Ω / GND |
| Active buzzer | + / − | 5 V / collector of an NPN (S8050, 2N2222); base ← 1 kΩ ← GPIO 47; emitter → GND |

All grounds together. If the matrix shows garbage, put a 74HCT125 level shifter on DIN, CLK and CS (the
MAX7219 runs at 5 V and the ESP32 talks at 3.3 V).

What they do:
- **Matrix:** winks and scrolls `HEY NOVA` at boot (if it runs sideways or mirrored, change `MATRIX_ROTATE` /
  `MATRIX_FLIP` in `board.h`), then a face: smiling while any light is on, sleepy when all are off, sad when
  the speech engine isn't running; an open mouth while it listens; `KITCHEN ON` and the like whenever a light
  changes, from voice, app, button or automation.
- **RGB LED:** the mood light: the colour and brightness picked in the app, and the app's background follows
  it. It turns blue while listening and flashes green when a command is accepted, then goes back to its colour
  (`RGB_SHOWS_VOICE false` keeps it on the colour). While it's off, a slow red blink says the speech engine
  isn't running.
- **Buzzer:** one beep on "Hey Nova", two when a command is accepted. `BUZZER_ON false` silences it.

### Appliances added from the app

The app's **Appliances** screen can add an appliance to any room: one of the room's own fittings or a lamp,
pendant, strip, fan or socket placed on its floor. It's wired to one of the free pins the board offers
(`ADDABLE_PINS` in `board.h`, minus the ones in use) or "not wired yet" (it then switches in the app, by voice
and in automations only). The board keeps them, and any renames, in flash (`outputs` in NVS), so they survive a
restart; removing an appliance also removes the automations that switched it. At most 12 (`MAX_ADDED`). With
every output of `board.h` in place only 39, 41 and 48 are free: delete the outputs you haven't wired from
`OUTPUTS_CONFIG` to offer their pins. The S3 has 8 PWM channels; the lamp and the RGB LED use 4, so up to 4
added appliances can be dimmable.

Free: 39, 41 (a DHT22 later), 48. Never use 0, 3, 45, 46 (strapping), 19/20 (USB), 26-37 (flash and
PSRAM), 38/40/42 (microphone) or 21 (STATUS LED).
