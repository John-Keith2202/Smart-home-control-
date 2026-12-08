# Voice Light Controller – firmware

ESP32-S3-WROOM-1-**N8R8** + INMP441 microphone + relay. Speech recognition runs **on the chip**
(Espressif ESP-SR: wake word *"Hi ESP"* + English command recognition), no internet needed.

> **New: control the lamp from a phone too.** [`voice_light_app/`](voice_light_app/README.md) is this
> sketch plus Wi-Fi and the HomeNode app: voice, the BOOT button and the phone all switch the same lamp
> and stay in sync. Not yet tested on a board; the sketch below is still the proven one.

## Using it
1. Say **"Hi ESP"** – the blue STATUS LED turns on (listening).
2. Say a command:
   | Lamp ON | Lamp OFF | Toggle |
   |---|---|---|
   | "Turn on the light", "Switch on the light", "Lights on" | "Turn off the light", "Switch off the light", "Lights off" | "Toggle the light" |
3. After ~6 s without a command it goes back to waiting for "Hi ESP".
4. The **BOOT** button toggles the lamp by hand at any time.

STATUS LED: steady = listening, quick flicker = command accepted, fast blinking = speech engine
did not start (open the serial monitor at 115200 to see why).

## Flash the ready-made image (easiest)
`binaries/voice_light_full_8MB.bin` contains bootloader, partition table, app **and** the speech model.
Disconnect mains, plug in USB-C, then:

```
pip install esptool
cd binaries
./flash.sh /dev/ttyACM0      # Linux/macOS
flash.bat COM5               # Windows
```
If the port does not appear: hold **BOOT**, tap **RESET**, release BOOT, and try again.
Browser alternative: https://espressif.github.io/esptool-js/ → add the file at address `0x0`.

## Build it yourself (Arduino IDE 2 or arduino-cli)
* Board package: **esp32 by Espressif, 3.3.x**
* Board settings (already stored in `voice_light/sketch.yaml`):

  | Setting | Value |
  |---|---|
  | Board | ESP32S3 Dev Module |
  | USB CDC On Boot | Enabled |
  | USB Mode | Hardware CDC and JTAG |
  | Flash Size | 8MB |
  | Flash Mode | QIO 80MHz |
  | PSRAM | **OPI PSRAM** |
  | Partition Scheme | Huge APP (the sketch's own `partitions.csv` overrides the table) |

```
arduino-cli compile --fqbn "esp32:esp32:esp32s3:CDCOnBoot=cdc,USBMode=hwcdc,FlashSize=8M,FlashMode=qio,PSRAM=opi,PartitionScheme=huge_app" --output-dir build voice_light
```
**Important:** a normal Arduino *Upload* only writes the app. The speech model must be written once
to `0x310000` (it is not erased by later uploads):
```
esptool --chip esp32s3 --port /dev/ttyACM0 write-flash 0x310000 binaries/srmodels.bin
```
(`srmodels.bin` also appears in the build folder.)

## Pin map (matches the PCB)
| Function | GPIO | PCB |
|---|---|---|
| INMP441 SCK | 38 | J3 pin 5 |
| INMP441 WS | 40 | J3 pin 4 |
| INMP441 SD | 42 | J3 pin 3 |
| Relay (HIGH = lamp on) | 8 | Q1 → K1 |
| Status LED | 21 | D4 |
| BOOT button | 0 | SW2 |

## Flash layout (8 MB)
| Partition | Offset | Size |
|---|---|---|
| nvs | 0x9000 | 20 KB |
| app0 | 0x10000 | 3 MB |
| model (ESP-SR) | 0x310000 | 3.9 MB |
| spiffs | 0x6F0000 | 1 MB |

Option: set `RESTORE_LAST_STATE = true` in the sketch to bring the lamp back to its last state after a power cut.
