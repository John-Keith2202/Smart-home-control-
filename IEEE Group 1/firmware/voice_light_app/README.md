# Voice Light + App

The `voice_light` sketch with Wi-Fi added. The lamp on the IEEE Group 1 PCB can now be switched three
ways, and all three stay in sync:

| How | What happens |
| --- | --- |
| Voice | "Hi ESP" → "Turn on the light". Recognised on the chip (ESP-SR), no internet needed |
| BOOT button | toggles the lamp, as before |
| Phone | the HomeNode app, which this board serves itself at `http://voicelight.local` |

The app shows the lamp, whether the board is listening, what it last heard, every phrase it
understands, and an activity log that says who made each change (by voice, with the button, or from
the app). The original `../voice_light` sketch and the binaries in `../binaries` are unchanged.

> **Status: written, not yet compiled or run on a board.** The app and protocol were tested against
> the simulator (below), the app bundle was checked byte for byte, but this sketch has never been built.
> Expect small fixes the first time.

## Try the app first, without the board

```sh
cd ../../../IEEE
PROFILE=voice-light node mock-esp/server.mjs
# open http://localhost:8080. In the terminal: w = "Hi ESP", 1 = lights on, 0 = lights off,
# t = toggle, b = BOOT button
```

## Build and flash

1. Arduino IDE 2 with **esp32 by Espressif 3.3.x**. Board settings are in `sketch.yaml`
   (ESP32S3 Dev Module, 8 MB flash, **OPI PSRAM**, USB CDC on boot); `partitions.csv` here is the same
   as `voice_light`'s, so the speech model stays at `0x310000`.
2. Library Manager: **ESP Async WebServer** and **Async TCP** (both by ESP32Async), **ArduinoJson** 7.
3. `cp secrets.example.h secrets.h` and fill in your Wi-Fi.
4. Upload. If this board never had the speech model, write it once (see `../README.md`):
   `esptool --chip esp32s3 --port /dev/ttyACM0 write-flash 0x310000 ../binaries/srmodels.bin`
5. Serial monitor at 115200 shows the address. Open `http://voicelight.local` or that IP on a phone on
   the same Wi-Fi. If the board can't join your Wi-Fi in 15 s, it opens its own network
   `VoiceLight-Setup` and the app is at `http://192.168.4.1`.

**Disconnect mains before plugging in USB**, as with the original firmware.

### The app is inside the firmware

`app_bundle.h` holds the whole web app (85 KB packed), generated from `IEEE/app` by
`node IEEE/tools/bundle-app.mjs`. Run that again after changing the app, then upload. There is no
filesystem image to flash, so nothing can land on the speech model's partition by mistake.

## What's different from voice_light

- Wi-Fi joins in the background: voice and the button work from the first second, with or without a network.
- Voice (ESP-SR task), the app (AsyncTCP task) and the button (`loop()`) all change the lamp through
  `setLamp()`, which works under a spinlock and queues an event. `loop()` then saves the state (if
  `RESTORE_LAST_STATE`), prints it and tells every connected app.
- Speech engine or microphone failing no longer stops the board: the app and button keep working,
  and the app says the speech engine is not running.
- Serial prints free heap and PSRAM after start-up. If the speech engine fails to start only in this
  sketch, memory is the first suspect: try moving `startWifi()` after `ESP_SR.begin()`.

## Things to check on the first real run

- [ ] It compiles with esp32 core 3.3.x and the two ESP32Async libraries
- [ ] "Hi ESP" still works with Wi-Fi on (Wi-Fi and the speech engine share the CPU and RAM)
- [ ] The app loads at `http://voicelight.local` and the lamp switches from the phone
- [ ] Voice and the BOOT button changes show up in the app at once, with "by voice" / "with the button"
- [ ] Unplugging the router: the app reconnects when it's back; voice keeps working throughout
