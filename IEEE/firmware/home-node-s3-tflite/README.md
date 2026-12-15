# HomeNode S3 + Luganda TFLite commands

A copy of `../home-node-s3` whose voice commands are **Luganda, recognised by our own TensorFlow Lite model**
(`main/kws.h`, trained in `../../tools/luganda-kws`) instead of MultiNet. "Hey Nova" (WakeNet) is unchanged.
After the wake word it waits for speech, takes 3.5 s of it (with 0.3 s from just before), and the model picks one of
the phrases of `tools/luganda/phrases.txt`, or "not a command". It acts when it is at least `VOICE_KWS_THRESHOLD`
(50 %, `main/voice.h`) sure.

What differs from `../home-node-s3`: `main/kws.h` (TFLite Micro), `main/kws_model.h` (made by `train.py`),
`main/audio_preprocessor_int8_model_data.h` (Espressif's micro_speech front end, Apache 2.0), the detect task in
`main/voice.h`, `espressif/esp-tflite-micro` in `main/idf_component.yml`, and a 512 KB bigger app partition
(`partitions.csv`: the unused spiffs partition gave the room). **The partition table differs, so the first flash
must be a full one** (`flash`, not `app-flash`).

```sh
. ~/esp/esp-idf-v5.5/export.sh
cd IEEE/firmware/home-node-s3-tflite
idf.py build
idf.py -p /dev/ttyACM0 flash monitor        # full flash the first time; later: app-flash monitor. Ctrl+] quits
```
On the monitor, after "Hey Nova" and a phrase:
```
[voice] heard "koleeza ettaala mu ddiiro" (p=0.94; or "zikiza ettaala mu ddiiro" 0.03) in 180 ms
[light] ON (voice)
```
or `[voice] heard someone, but not a command it knows (best guess "..." p=0.41; ...)`.

Accuracy with real people (close the monitor first): `cd ../../tools/luganda && .venv/bin/python luganda.py board-test --echo --rounds 3`

---

# HomeNode S3: every room's lights, by app and by "Hey Nova"

The room node (`../home-node`) for the **IEEE Group 1 PCB** (ESP32-S3-WROOM-1-N8R8), with on-chip voice
control. The lights of every room can be switched four ways, and every open app stays in sync:

| How | What happens |
| --- | --- |
| App | the HomeNode app, served by the board at `http://homenode.local` (protocol: `../../docs/API.md`) |
| Voice | **"Hey Nova"**, then e.g. **"turn on the kitchen light"**. Recognised on the chip, no internet |
| BOOT button | a press toggles the living-room light (the PCB's relay); hold it for a second for party mode |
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
| The nook under the stairs | "turn on / off the nook light" (the LED strip), "turn on / off the reading lights" |
| Outside | "turn on / off the carport lamp" (the security lamp over the cars) |
| Bedrooms | "turn on / off the bedroom one light" (two, three) |
| Bathroom | "turn on / off the bathroom light" |
| Living room | "turn on / off the mood light" (the RGB LED, in the colour the app last picked) |
| Added from the app | "turn on / off the &lt;its name&gt;", when the name is words only ("Desk lamp", not "Lamp 2") |
| Everywhere | "turn on / off all the lights" (not the fan, sockets or other appliances) |
| Just for fun | "start the party" or "party mode", "stop the party"; "good night" (every light off, a moon); "good morning" (a sun); "thank you" |
| Questions | "what is the temperature" / "how hot is it" (needs the DHT11); "how bright is it" / "what is the light level" |
| Wi-Fi | "connect to the internet", "what is your address", "show your address": on the Wi-Fi, it scrolls `IP 192.168.1.7`; otherwise it joins `WIFI_SSID` again (the connecting animation) and then shows the address it got, or `NO WIFI 192.168.4.1` if it still can't |

`node IEEE/tools/test-commands.mjs` checks that the app and the board agree: every phrase typed into the app's command
box does what the board does with it, the outputs, rooms and fixture types match, and the Voice block groups each
phrase right. Run it after changing `board.h`, `main.cpp` or the app.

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
| Living: fan | 5 | | Nook LED strip (PWM dimmer) | 39 |
| | | | Nook reading lights | 48 |
| | | | Bedroom 1 | 17 |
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
| DHT11 (optional; DHT22 also works: `DHT_TYPE` in board.h) | + / data / − | 3.3 V / GPIO 41, with 10 kΩ to 3.3 V (3-pin modules have it) / GND |

All grounds together. If the matrix shows garbage, put a 74HCT125 level shifter on DIN, CLK and CS (the
MAX7219 runs at 5 V and the ESP32 talks at 3.3 V).

What they do:
- **Matrix:** a face that shows what's going on. It winks and scrolls `HEY NOVA` at boot (`MATRIX_ROTATE` in
  `board.h` turns it a quarter turn clockwise at a time; `MATRIX_FLIP` if it comes out mirrored). While it joins
  Wi-Fi, the signal builds up arc by arc; joined: the full signal, a tick and a grin; couldn't join: the signal
  flashing with a cross, then a tear (the address is on the serial monitor and in the app).
  Party mode, greetings, dizziness and idle tricks: see the top of `main/matrix.h`.
  - At rest: smiling and blinking while a light is on, asleep and snoring when everything is off, unsure without
    Wi-Fi, sad (with a tear) when the speech engine isn't running.
  - The faces are just eyes and a mouth, with no outline round them.
  - After "Hey Nova": an excited bounce, then all ears, with a bar along the bottom row as the timer: it runs out
    from the right until the command time is up, starts again after each command, and blinks with wide eyes in
    the last 1.5 s.
  - A command or any change, without words: a picture of the room (sofa, table, pot, car, stairs, the nook under
    the stairs, door, bed with 1-3 dots, bath), then the appliance: a bulb that shines, a fan that spins, a lamp that
    glows, a beating heart for the mood light, a plug; the step lights light one step after another from the bottom,
    the nook's strip lights along its length and its light falls onto the seat, the reading light pours a cone of
    light down. Bright and moving when it goes on; off, dim, the light going out the way it came, then still.
  - Spoken to, but no command it knows: it shakes its head, puzzled, then `?`. Nothing said: a straight face.
  - "What's the temperature": a thermometer fills up (10-35 °C), then the sun (28 °C and up), a snowflake and a
    shiver (18 °C and under) or a content face, and the number, e.g. `24C`. No sensor: it shakes its head,
    `NO SENSOR`.
  - "How bright is it": bars grow to the level, then the moon, a bulb or the sun, and e.g. `LIGHTS 40%`: how lit
    the house is (every light, by how far it's turned up), or what an LDR measures (`LIGHT_SENSOR_PIN`).
- **RGB LED:** the mood light: the colour and brightness picked in the app, and the app's background follows
  it. It turns blue while listening and flashes green when a command is accepted, then goes back to its colour
  (`RGB_SHOWS_VOICE false` keeps it on the colour). While it's off, a slow red blink says the speech engine
  isn't running.
- **Buzzer:** one beep on "Hey Nova", two when a command is accepted. `BUZZER_ON false` silences it.

### Appliances added from the app

The app's **Appliances** screen can add an appliance to any room: one of the room's own fittings, or a ceiling
light, floor lamp, LED strip, RGB lamp, robot vacuum, fan or socket placed on its floor. It's wired to one of the
free pins the board offers (`ADDABLE_PINS` in `board.h`, minus the ones in use; an RGB lamp takes three, red,
green and blue, each through its own resistor) or "not wired yet" (it then switches in the app, by voice and in
automations only). The board keeps them, and any renames, in flash (`outputs` in NVS), so they survive a
restart; removing an appliance also removes the automations that switched it. At most 12 (`MAX_ADDED`). With
every output of `board.h` in place only 39, 41 and 48 are free: delete the outputs you haven't wired from
`OUTPUTS_CONFIG` to offer their pins. The S3 has 8 PWM channels; the lamp, the nook's LED strip and the RGB LED use 5, which leaves 3 for
added dimmers (one each) and RGB lamps (three each).

The carport security lamp (`carport_light`) has no pin yet (`NOT_WIRED` in `board.h`): it switches in the app, by
voice and in automations, and the matrix shows it, but nothing is driven until you give it a pin (through a relay
module for a mains floodlight), which means dropping an output you haven't wired.

Free: none (41 is the DHT11; the nook under the stairs took 39 and 48). Never use 0, 3, 45, 46 (strapping), 19/20 (USB), 26-37 (flash and
PSRAM), 38/40/42 (microphone) or 21 (STATUS LED).
