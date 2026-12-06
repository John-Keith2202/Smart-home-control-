# Voice command recognition on an ESP32

You train a small neural network on your PC to recognise a few spoken words ("keywords"),
shrink it, and run it on an ESP32 with a cheap I2S microphone. It works fully offline:
no internet, no cloud, and the audio never leaves the chip.

> Read **[DOS_AND_DONTS.md](DOS_AND_DONTS.md)** before you record anything. It will save you hours.

---

## 1. How it works (the short version)

This is called **keyword spotting (KWS)**. It is not full speech-to-text like Siri. The model
can only choose between the few words you trained it on, plus "silence" and "unknown".

```
 microphone ──► 1 second of audio ──► spectrogram ("picture" of the sound) ──► tiny CNN ──► "hello" 94%
 (16 000 samples/s)                    49 time steps × 40 frequency bands        (~25k numbers)
```

1. **Audio.** The mic samples sound 16 000 times per second. We always look at the last 1 second.
2. **Features (log-mel spectrogram).** Raw audio is hard for a small model to use. So we cut the
   second into 49 short overlapping slices (32 ms each, one every 20 ms), use an FFT to measure
   how much energy each slice has at each pitch, group the pitches into 40 bands spaced the way
   human hearing works (the "mel" scale), and take the log. The result is a 49×40 grid of
   numbers, basically a grayscale image of the sound.
3. **Model.** A small convolutional neural network (CNN), the same kind used to recognise
   images, looks at that picture and outputs one probability per class, for example
   `_silence_ 0.01, _unknown_ 0.03, hello 0.94, stop 0.02`.
4. **Training.** You show it hundreds of labelled examples. It adjusts its weights until its
   guesses match the labels. *Augmentation* makes extra training examples by shifting your
   clips in time, changing the volume and mixing in background noise, so the model copes
   with real rooms.
5. **Quantisation.** The trained model uses 32-bit decimals. We convert it to 8-bit integers
   (`int8`), which makes it about 4× smaller and much faster on the ESP32. It loses very
   little accuracy, and `train.py` measures exactly how much.
6. **On the ESP32.** Every 250 ms the firmware takes the newest 1 s of audio, computes the same
   spectrogram (C++ port of the Python code), runs the model with TensorFlow Lite Micro,
   averages the last 3 results, and reports a word when the average is above 80%.

**The golden rule:** the ESP32 must turn audio into features *exactly* like the training
code does. That's why `train.py` writes the settings into `model_settings.h`, and why
`test_features.py` exists to check they match.

---

## 2. What you need

**Hardware**
- An ESP32 board. **ESP32-S3** is recommended (faster, more RAM). A plain ESP32 (WROOM-32) also works.
- An **INMP441** I2S MEMS microphone module (about $2 to $4). Analog mics like the MAX9814 are noisier and need different code.
- Jumper wires and a USB cable.

**Wiring (INMP441 → ESP32)**

| INMP441 | ESP32 (default in sketch) | Notes |
|---|---|---|
| VDD | 3.3V | **not 5V** |
| GND | GND | |
| L/R | GND | selects left channel |
| SCK | GPIO 14 | |
| WS | GPIO 15 | |
| SD | GPIO 32 | on ESP32-S3 pick another free pin (GPIO 32 doesn't exist there) and change `kPinSd` |

Pins are set at the top of `firmware/esp32_kws/esp32_kws.ino`.

**Software**
- Python 3.10 to 3.12 (TensorFlow doesn't support newer versions yet). A `.venv` with Python 3.11 is already set up in this folder.
- [Arduino IDE 2.x](https://www.arduino.cc/en/software) with:
  - Board package **esp32 by Espressif Systems**, version **3.x** (Boards Manager)
  - Library **TensorFlowLite_ESP32** (Library Manager)
- For `record_samples.py` on Linux: `sudo pacman -S portaudio` (Arch) or `sudo apt install libportaudio2` (Debian/Ubuntu)

---

## 3. Project layout

```
.
├── README.md                 <- you are here
├── DOS_AND_DONTS.md          <- best practices and what each choice implies
├── requirements.txt
├── data/                     <- PUT YOUR VOICE SAMPLES HERE (see data/README.md)
│   ├── <keyword>/*.wav
│   ├── _unknown_/*.wav
│   └── _background_noise_/*.wav
├── scripts/
│   ├── kws_common.py         <- shared settings + feature extraction
│   ├── record_samples.py     <- record clips with your PC mic
│   ├── check_dataset.py      <- sanity-check data/ before training
│   ├── train.py              <- train, quantise, export to firmware
│   └── test_features.py      <- check the ESP32 C++ features match Python
├── models/                   <- created by train.py
└── firmware/esp32_kws/
    ├── esp32_kws.ino         <- Arduino sketch
    ├── audio_features.h      <- spectrogram in C++
    ├── model_data.h          <- generated: the model
    └── model_settings.h      <- generated: labels + settings
```

---

## 4. Step by step

```bash
cd /home/keith/Desktop/Demo/1
source .venv/bin/activate              # do this in every new terminal
# (first time on another machine: python3.11 -m venv .venv && pip install -r requirements.txt)
```

**Step 1: Pick your words.** 1 to 4 words to start with. Choose words that sound clearly different
and have 2+ syllables ("computer", "lights on"). See DOS_AND_DONTS.md.

**Step 2: Collect samples** (into `data/`, see [data/README.md](data/README.md)):
```bash
python scripts/record_samples.py --label hello -n 100
python scripts/record_samples.py --label stop  -n 100
python scripts/record_samples.py --label _unknown_ -n 100    # say random OTHER words
python scripts/record_samples.py --noise --seconds 120       # room noise
```
Get other people to record too. More voices = works for more people.

**Step 3: Check the data**
```bash
python scripts/check_dataset.py
```

**Step 4: Train**
```bash
python scripts/train.py
```
This takes a few minutes on a normal CPU. At the end you'll see:
- **Test accuracy (float)** and **(int8)**: how often it was right on clips it never trained on. They should be close.
- **Confusion matrix**: which words get mixed up with which. Big numbers off the diagonal = those words are confused.

**Step 5: Verify the C++ features match**
```bash
python scripts/test_features.py      # should print PASS
```

**Step 6: Flash the ESP32**
1. Open `firmware/esp32_kws/esp32_kws.ino` in Arduino IDE.
2. Select your board (Tools → Board → esp32 → e.g. "ESP32S3 Dev Module") and port.
3. Upload. Open Serial Monitor at **115200** baud.
4. You should see `Model ready...` then `DETECTED: hello (93%)` when you speak.

**Step 7: Tune the microphone level.** Set `kPrintLevels = true`, upload, and speak at your normal
distance. Peaks around 0.3 to 0.7 are good. If it's always tiny, lower `kMicShift` (for example 12).
If it says CLIPPING, raise it. Set it back to `false` afterwards.

**Step 8: Improve.** Too many false triggers? Add more `_unknown_` and noise clips, or raise
`kDetectThreshold`. Missing your word? Record more samples of it, ideally **with the ESP32's
own mic in the real room**, and retrain. Repeat steps 4 to 6.

---

## 5. Troubleshooting

| Problem | Likely cause / fix |
|---|---|
| `pip install tensorflow` fails | Your Python is too new. Use 3.10 to 3.12 |
| `PortAudio library not found` | Install portaudio (see Software above) |
| `ESP_I2S.h: No such file` | esp32 board package is 2.x. Update to 3.x in Boards Manager |
| TensorFlowLite_ESP32 fails to compile | Library/core version mismatch. Try a different library version, or use ESP-IDF with Espressif's `esp-tflite-micro` component (same model and features code) |
| `AllocateTensors failed` | Raise `kTensorArenaSize` |
| `Didn't find op for builtin opcode` | The model uses a layer not registered in `setup()`. Add it to the resolver |
| Detects nothing | Mic level (step 7), wiring, L/R pin to GND, wrong `kPinSd` |
| Detects everything | Not enough `_unknown_`/noise data, or the threshold is too low |
| Great on PC, bad on ESP32 | Training mic ≠ ESP32 mic. Record some training data through the INMP441 |

## 6. Alternatives you should know about

- **[Edge Impulse](https://edgeimpulse.com)**: a web tool that does all of this with a GUI and exports ESP32 code. Very beginner friendly, free for personal use.
- **[ESP-SR](https://github.com/espressif/esp-sr)** (Espressif, ESP32-S3): has a ready-made wake word engine (WakeNet) plus MultiNet, which recognises up to 200 English/Chinese commands that you *type in* with no training. Custom wake words are trained by Espressif.

This project shows the do-it-yourself path so you understand every step.
