# Voice Lights: ESP32-S3 (N8R8) + MAX7219

Say **"Hey Nova"**, then a command such as **"lights on"** or **"turn off the lights"**.
The 8x8 MAX7219 matrix shows a smiley when idle and reacts to everything you say, picking a
different animation each time (see [Reactions](#reactions)).

Everything runs offline on the chip, using Espressif's esp-sr (WakeNet + MultiNet7).

## Wiring

| Part | Pin | ESP32-S3 |
|---|---|---|
| INMP441 mic | VDD / GND | 3V3 / GND |
| | SCK | GPIO 5 |
| | WS | GPIO 6 |
| | SD | GPIO 4 |
| | L/R | GND |
| MAX7219 | VCC / GND | 5V / GND |
| | DIN | GPIO 11 |
| | CLK | GPIO 12 |
| | CS | GPIO 10 |
| Relay / LED | IN | GPIO 7 |
| Buzzer | + / − | GPIO 21 / GND |

All pins and options are in `main/board_config.h`:
- **Relay switches on LOW?** Most cheap relay boards do. Set `LIGHT_ACTIVE_LEVEL 0`.
- **Face sideways or mirrored?** Change `MATRIX_ROTATION` (0-3, currently 1 = 90° clockwise) or `MATRIX_MIRROR`.
- **Active buzzer (beeps on its own when powered)?** Set `BUZZER_PASSIVE 0`. A 5 V buzzer needs a
  transistor; a small 3.3 V one can go straight on the pin.
- **4-in-1 matrix board?** Set `MATRIX_NUM_MODULES 4`. Every module shows the same face.
- **Wake word hard to trigger?** Lower `MIC_SAMPLE_SHIFT` (e.g. 12) to add mic gain.
- **Buzzer too loud or too quiet?** Change `BUZZER_VOLUME` (1-100). If an active buzzer sounds
  rough or goes silent at low values, set it to 100 and put a 100-470 Ω resistor in series instead.
- **Display too dim at night?** Raise `NIGHT_BRIGHTNESS`. Change `DOZE_AFTER_MS` for when it naps.

Don't use GPIO 26-37, because the flash and PSRAM use them.

## Upload from Kitty or another terminal (Linux)

Open **Kitty** on your computer and run the commands below there. This project uses ESP-IDF's
`idf.py` command to build and upload the firmware over USB. Your IDE may load ESP-IDF
automatically; in Kitty, load it yourself in each new terminal window or tab.

These steps use the existing ESP-IDF installation at `~/esp/esp-idf`. If you installed it
elsewhere, replace that path. If ESP-IDF is not installed yet, follow Espressif's
[Linux setup guide](https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/get-started/linux-macos-setup.html)
first.

### 1. Load ESP-IDF (once per terminal window or tab)

Kitty runs a shell such as bash, zsh, or fish. Use **one** of these commands, matching your shell.

**Bash or zsh:**

```sh
source ~/esp/esp-idf/export.sh
```

**Fish:**

```fish
source ~/esp/esp-idf/export.fish
```

Check that the tools are available:

```sh
idf.py --version
```

This should print an ESP-IDF version. If fish reports `Unsupported use of '='`, use
`export.fish` instead of `export.sh`.

### 2. Plug in the board and find its port

Connect the ESP32-S3 using a USB **data** cable, then list the serial ports:

```sh
python -m serial.tools.list_ports
```

Look for a port such as `/dev/ttyACM0` (native USB) or `/dev/ttyUSB0` (USB-to-serial adapter).
If unsure, run the command with the board unplugged, then again after plugging it in; use the
port that appears. The examples below use `/dev/ttyACM0`; replace it with your board's port.

### 3. Allow access to the port (one-time setup, if needed)

If uploading reports `Permission denied`, check the port's group:

```sh
ls -l /dev/ttyACM0
```

On **Arch Linux**, the group is usually `uucp`. Add your user to it once:

```sh
sudo usermod -aG uucp "$USER"
```

On **Ubuntu/Debian**, the group is usually `dialout`; use `sudo usermod -aG dialout "$USER"`
instead. Match the group shown by `ls -l`.

**Log out of your desktop session and log back in** for the change to apply. Then reopen Kitty
and repeat step 1. This access persists after unplugging the board.

### 4. Go to the project folder and build

```sh
cd ~/Desktop/Demo/group/voice_lights
idf.py build
```

### 5. Upload

```sh
idf.py -p /dev/ttyACM0 flash
```

This builds the project and writes the bootloader, partition table, app, and speech models.
Use it for the first upload and whenever you change speech models or the partition layout.
After a successful full upload, if you only changed application code in `main/`, this faster
version uploads just the app:

```sh
idf.py -p /dev/ttyACM0 app-flash
```

`flash` and `app-flash` both build first, so step 4 is optional once you know the code compiles.

### 6. Watch what the board is doing (optional)

```sh
idf.py -p /dev/ttyACM0 monitor
```

This prints startup logs and messages when it hears the wake word or a command. Press
**Ctrl + ]** to exit and release the serial port.

### Quick upload and monitor

Once port permissions are set, this is the everyday workflow in a new Kitty tab.
For **bash or zsh**:

```sh
source ~/esp/esp-idf/export.sh
cd ~/Desktop/Demo/group/voice_lights
idf.py -p /dev/ttyACM0 flash monitor
```

For **fish**:

```fish
source ~/esp/esp-idf/export.fish
cd ~/Desktop/Demo/group/voice_lights
idf.py -p /dev/ttyACM0 flash monitor
```

Replace `/dev/ttyACM0` with the port found in step 2. `flash monitor` builds, uploads, and opens
the live logs in one command. Exit with **Ctrl + ]** before uploading from another terminal.

### If something goes wrong

| Problem | Fix |
|---|---|
| `Permission denied` on the port | Follow step 3, including logging out and back in. Run `idf.py` as your normal user. |
| No port appears | Try a USB data cable and another USB port; a charging-only cable cannot upload code. |
| `Failed to connect` | Hold **BOOT**, tap **RESET** (sometimes labeled **EN**), then release **BOOT**. Repeat step 2 in case the port changed, then upload again. |
| `port is busy` / `Resource busy` | Exit any open `monitor` with Ctrl + ], including the IDE's serial monitor, and try again. |
| `idf.py: command not found` or `Unsupported use of '='` | Repeat step 1 in the same Kitty tab, using the export script for your shell. |
| `export.sh` or `export.fish`: no such file | Replace `~/esp/esp-idf` with your actual ESP-IDF installation path. |
| You edited `sdkconfig.defaults` (e.g. new wake word) and nothing changed | Run `rm sdkconfig`, then `idf.py -p /dev/ttyACM0 flash`. |

See Espressif's [build, flash, and monitor guide](https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/get-started/start-project.html)
for more details.

## Choosing the wake word

Enable exactly **one** wake word in `sdkconfig.defaults`, then delete `sdkconfig` and rebuild:

```
CONFIG_SR_WN_WN10_HEYNOVA=y
```

Alternatively, run `idf.py menuconfig` → *ESP Speech Recognition* → *Load Multiple Wake Words*.

**"Hey ..." words**

| Wake word | Config line |
|---|---|
| Hey Nova *(default)* | `CONFIG_SR_WN_WN10_HEYNOVA=y` |
| Hey Buddy | `CONFIG_SR_WN_WN10_EN_HEYBUDDY=y` |
| Hey Hermes | `CONFIG_SR_WN_WN10_HEYHERMES=y` |
| Hey / Hi Muse | `CONFIG_SR_WN_WN10_HIMUSE=y` |
| Hey Pamet | `CONFIG_SR_WN_WN10_HEYPAMET=y` |
| Hey Willow | `CONFIG_SR_WN_WN9_HEYWILLOW_TTS=y` |
| Hey Wanda | `CONFIG_SR_WN_WN9_HEYWANDA_TTS=y` |
| Hey Kira | `CONFIG_SR_WN_WN9_HEYKIRA_TTS3=y` |
| Hey Ivy | `CONFIG_SR_WN_WN9_HEYIVY_TTS2=y` |
| Hey Ily | `CONFIG_SR_WN_WN9_HEYILY_TTS2=y` |
| Hey GiGi | `CONFIG_SR_WN_WN9L_HEYGIGI_TTS3=y` |
| Hey Printer | `CONFIG_SR_WN_WN9_HEYPRINTER_TTS=y` |

**Other English words**

| Wake word | Config line |
|---|---|
| Hi ESP | `CONFIG_SR_WN_WN10_HIESP=y` (or the older `CONFIG_SR_WN_WN9_HIESP=y`) |
| Alexa | `CONFIG_SR_WN_WN10_ALEXA=y` (or `CONFIG_SR_WN_WN9_ALEXA=y`) |
| Jarvis | `CONFIG_SR_WN_WN9_JARVIS_TTS=y` |
| Computer | `CONFIG_SR_WN_WN9_COMPUTER_TTS=y` |
| Sophia | `CONFIG_SR_WN_WN9_SOPHIA_TTS=y` |
| Mycroft | `CONFIG_SR_WN_WN9_MYCROFT_TTS=y` |
| Astrolabe | `CONFIG_SR_WN_WN9_ASTROLABE_TTS=y` |
| Blue Chip | `CONFIG_SR_WN_WN9_BLUECHIP_TTS2=y` |
| Mosaico | `CONFIG_SR_WN_WN10_MOSAICO=y` |
| Hi Joy / Hi Jolly / Hi Fairy | `..._WN9_HIJOY_TTS`, `..._WN9_HIJOLLY_TTS2`, `..._WN9_HIFAIRY_TTS2` |
| Hi Jason / Hi Andy / Hi Wall-E | `..._WN9_HIJASON_TTS2`, `..._WN9_HIANDY_TTS2`, `..._WN9_HIWALLE_TTS2` |
| Hi Lily / Hi Telly / Hi M Five | `..._WN9_HILILI_TTS`, `..._WN9_HITELLY_TTS`, `..._WN9_HIMFIVE` |
| Hi Stack Chan | `CONFIG_SR_WN_WN9L_HISTACKCHAN_TTS3=y` |

Hola / Hallo / Bonjour / Olá / Привет / こんにちは ESP, plus a number of Chinese words, are also
available in menuconfig.

`WN10` is Espressif's newest model generation. Models ending in `_TTS` were trained on synthetic
speech and tend to be a bit less reliable than the others. If one of them triggers poorly, try
**Hi ESP** or **Alexa**.

## Commands

Say the wake word first, then one of these:

| Command | Say | What happens |
|---|---|---|
| Lights on | "lights on", "turn on the light(s)", "turn the lights on", "switch on the lights" | light on |
| Lights off | "lights off", "turn off the light(s)", "turn the lights off", "switch off the lights" | light off |
| Toggle | "toggle the light(s)", "toggle lights", "flip the lights" | flips the light |
| Good morning | "good morning" | light on, sunrise |
| Good night | "good night" | light off, moon and stars, then the face falls asleep |
| Hello | "hello", "hi there" | waves "Hi" |
| Love | "i love you" | heart eyes and a heartbeat |
| Party | "party mode", "lets party" | dancing and fireworks on the display (the light isn't touched) |
| Mute | "be quiet", "mute the sound" | buzzer off, remembered after power-off |
| Unmute | "sound on", "unmute" | buzzer back on |
| Sleep | "go to sleep" | yawns and naps; the light isn't touched |
| Display brightness | "dim the display", "brighten the display" | face brightness down/up, remembered after power-off |

After the wake word, you have 6 s to say the command (`COMMAND_TIMEOUT_MS`).

### Adding your own commands

Commands live in `s_commands` in `main/voice.c`, as text plus its pronunciation code. To get the
pronunciation code for a new phrase, use Espressif's tool (needs `pip install g2p_en pandas`):

```sh
python managed_components/espressif__esp-sr/tool/multinet_g2p.py -t "open the curtains"
```

Then add a line such as `{ CMD_MY_THING, "open the curtains", "<code it printed>" },` and handle
`CMD_MY_THING` in `run_command()`.

## Reactions

Each reaction is picked at random, and never the same one twice in a row.

| When | What the display does |
|---|---|
| Wake word heard | One of: excited bouncing face, sound waves ("I'm listening"), wide eyes darting around, heart eyes. It keeps this up until you give a command. |
| Lights on | One of: bulb flickering on, light switch flipping up with sparks, sunrise, light flooding in from the bottom |
| Lights off | One of: bulb fading out, switch flipping down to a moon and stars, sunset, eyes getting heavy and dozing off |
| Already on / off | A tick ✓, then a sun with a wink, or a moon |
| No command heard | One of: confused "?", shrug, head shake, sad face with a tear |
| Idle | Smiley face that blinks (sometimes twice). Dims while the lights are off. |
| Idle for 20 s | Playful animations in shuffled order: looking around, wink, heartbeat, tongue out, snooze, bouncing ball, sparkles, rain, spiral, heart eyes, yawn, sunglasses, dizzy, laughing, peek-a-boo, fireworks, worm, dancing |
| Idle for 3 min | Falls asleep. It looks startled when you wake it with the wake word. |

## Buzzer sounds

The sounds are short and quiet on purpose, so they don't get tiring.

| Event | Sound |
|---|---|
| Wake word recognised | one tick |
| "Lights on" recognised | tick-tick |
| "Lights off" recognised | one slightly longer, softer tone |
| Other commands, or lights already in that state | one tiny tick |
| Party | three quick ticks |
| No command heard | silent (the face shows it) |

The sounds are defined at the top of `main/buzzer.c`.
