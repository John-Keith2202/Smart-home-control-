# Luganda voice commands: the model, its data, and how it is trained

This explains how the HomeNode S3 understands spoken Luganda: where the training data comes from, what each
script does to it, how the model is trained and shrunk for the chip, how the chip runs it, and how to test
every step. Read it before you record, retrain or change a phrase.

Short version: **"Hey Nova"** (an English wake word, built into Espressif's esp-sr) wakes the board. The
board then takes 3.5 seconds of what you say and hands them to **our own neural network**. That network was
trained on Luganda audio and picks one of 27 phrases, or "not a command". Everything runs on the ESP32-S3.
Nothing goes to the internet.

```
 "Hey Nova" ──► WakeNet (esp-sr, English) ──► beep, blue LED
 "koleeza ettaala mu ffumbiro" ──► 3.5 s window ──► features (40 × 174) ──► DS-CNN (int8, 48 KB) ──► kitchen_light ON
                                                    audio_preprocessor        kws_model.h            p = 0.94
```

---

## 1. Why we built our own model (the two attempts)

There are two Luganda approaches in the repo. The first one taught us why we needed the second.

| | Option A: phonemes (`IEEE/tools/luganda`) | Option B: our own model (`IEEE/tools/luganda-kws`) |
| --- | --- | --- |
| Idea | Espressif's command recogniser (MultiNet7) only knows English, but it accepts any phrase as a string of English phonemes. Luganda spelling is regular, so `luganda.py` turns each phrase into the closest English phonemes | Train a small keyword-spotting network on recordings of the Luganda phrases themselves |
| Training | **None.** Hand-written spelling rules, tuned by listening tests | A real neural network, trained on about 17,000 windows of audio |
| Firmware | `firmware/home-node-s3` (`VOICE_LUGANDA` in `board.h`, `main/luganda.h`) | `firmware/home-node-s3-tflite` (`main/kws.h`, `main/kws_model.h`) |
| Result | 72 % on the laptop with synthetic clips. On the board: "not a command it knows" for every phrase | 99.1 % of command windows right in validation (see section 6 for what that number does and doesn't mean) |
| Still used for | `phrases.txt` (the one phrase table both use), the laptop `listen` demo, the `board-test` scorer | the Luganda firmware |

Option A failed on the board because MultiNet hears with an "English ear". Tone and vowel length are lost,
and Luganda sounds like the double consonant in *ffumbiro* have no English phoneme. Option B learns the
actual sound of the phrases, so none of that is a problem.

---

## 2. The phrases: one table for everything

[`IEEE/tools/luganda/phrases.txt`](../tools/luganda/phrases.txt) is the **only** place the commands are
written. Both approaches, every script, and both firmwares read it, directly or through a generated file.

```
# what          | ON phrase                          | OFF phrase
light           | koleeza ettaala mu ddiiro          | zikiza ettaala mu ddiiro
kitchen_light   | koleeza ettaala mu ffumbiro        | zikiza ettaala mu ffumbiro
@all            | koleeza ettaala zonna              | zikiza ettaala zonna
@good_night     | sula bulungi
```

- `what` is an output id from `firmware/home-node-s3*/main/board.h` (`light`, `fan`, `bed2_light`, …), or one
  of the specials `@all`, `@good_night`, `@good_morning` and `@thanks`. The last three take one phrase only.
- *koleeza* = switch on, *zikiza* = switch off, *ettaala* = light, *mu* = in, *ku* = on/at.
- 12 outputs × on/off + 3 greetings = **27 phrases**. The model has 29 classes: those 27, plus
  `_silence_` (class 0) and `_unknown_` (class 1, "someone spoke, but not a command").

[`luganda-kws/phrases.py`](../tools/luganda-kws/phrases.py) reads the table and turns it into the class list
the model learns. Class order is file order, so **adding, removing or reordering a phrase changes the classes:
run `make_tts.py`, `prepare.py` and `train.py` again, then reflash.** A firmware with an old `kws_model.h`
would map the new labels to the wrong outputs.

> Have a fluent Luganda speaker check every phrase before a demo. The model learns whatever is written, typos
> included.

---

## 3. The data: where every clip comes from

Everything lives in `IEEE/tools/luganda-kws/data/`. It is **not in git** (about 840 MB; see `.gitignore`).
Download or record it again on a new machine.

| Folder | Size | Source | Becomes | Licence |
| --- | --- | --- | --- | --- |
| `tts/<phrase>/NNN.wav` | 123 MB | `make_tts.py`: Meta's MMS Luganda text-to-speech (`facebook/mms-tts-lug`), 60 variations of every phrase | the phrases | CC BY-NC 4.0 (non-commercial) |
| `real/<speaker>/<phrase>/NN.wav` | | `record.py --speaker <name>`: a real person on the laptop microphone | the phrases | ours |
| `real/<speaker>-board/<phrase>/NN.wav` | 15 MB (`keith-board`: 127 takes) | `record.py --speaker <name> --board`: the exact 3.5 s windows **the board's own microphone** captured | the phrases (most valuable data we have) | ours |
| `real_excluded/` | 1 MB | takes moved aside by hand (bad takes). `prepare.py` doesn't read this folder | nothing | ours |
| `../luganda/clips/<speaker>-<date>/` | | sessions recorded with `luganda.py test` (option A's test), with a `manifest.csv`. `synthetic-*` sessions are skipped | the phrases | ours |
| `makerere_keywords/<word>/*.raw` | 542 MB | Makerere AI Lab, *Agriculture Keywords Dataset* ([Zenodo 4347308](https://zenodo.org/records/4347308)): 129 Luganda words, ~40–80 speakers each | "other speech" (`_unknown_`) | CC BY 4.0 |
| `neg_sentences/*.wav` | 115 MB | Makerere AI Lab, [Data4Good](https://github.com/AI-Lab-Makerere/Data4Good) validated Luganda sentences | half: "other speech"; the other half: chatter mixed **behind** the commands | CC0 |
| `features.npz` | 47 MB | `prepare.py`'s output: every window, already turned into features | what `train.py` reads | |

Why the negative data matters as much as the phrases: a model shown only commands learns that every sound is
a command. The Makerere words and sentences teach it what Luganda that is *not* a command sounds like. That's
why its false-alarm rate on other speech is about 1 %, not 50 %.

Optional, gated (accept the terms on Hugging Face, then `uvx --from huggingface_hub hf auth login`):
Sunbird AI's [SALT](https://huggingface.co/datasets/Sunbird/salt) Luganda speech and
[urban noise from Uganda](https://huggingface.co/datasets/Sunbird/urban-noise-uganda-61k), for more "other
speech" and real background noise.

---

## 4. The pipeline, step by step

```
phrases.txt ──► make_tts.py ──► data/tts/
                record.py   ──► data/real/<speaker>[-board]/       ┐
                luganda.py test ► ../luganda/clips/<session>/      ├─► prepare.py ──► data/features.npz ──► train.py ─┬─► model/luganda_kws.tflite
                (downloads)  ──► data/makerere_keywords/, neg_sentences/ ┘                                            ├─► model/report.txt
                                                                                                                       └─► firmware/home-node-s3-tflite/main/kws_model.h
```

### Setup (once per machine)

```sh
cd IEEE/tools/luganda-kws
uv venv .venv --python 3.12
uv pip install --python .venv/bin/python "tensorflow-cpu==2.19.*" tflite-micro numpy scipy soundfile
uv pip install --python .venv/bin/python --index-url https://download.pytorch.org/whl/cpu torch
uv pip install --python .venv/bin/python transformers
```
TensorFlow needs Python 3.10–3.12. `torch` and `transformers` are only for `make_tts.py`.

### Step 1: synthetic speech (`make_tts.py`, about 1 hour on a CPU)

```sh
.venv/bin/python make_tts.py --per 60
.venv/bin/python make_tts.py --per 60 --workers 4 --worker 0   # split the work: run worker 0..3 in 4 terminals
```
For every phrase it generates 60 clips with the MMS Luganda voice. Each clip gets its own random speaking rate
(0.8–1.25×), voice variation (`noise_scale` 0.45–0.95) and timing variation (`noise_scale_duration`
0.5–1.1). The seed depends only on the phrase and the clip number, so the same clip comes out whichever worker
makes it. Clips already on disk are skipped, so it can be stopped and resumed. Output: 16 kHz mono WAV,
normalised to 80 % of full scale.

**Limitation:** it is one synthetic speaker. The model learns the phrases from it, but it learns *people* only
from real recordings (step 2).

### Step 2: real voices (`record.py`)

```sh
.venv/bin/python record.py --speaker keith --board                 # through the board's microphone (best)
.venv/bin/python record.py --speaker keith --board --only zikiza   # only the "off" commands
.venv/bin/python record.py --speaker amina --takes 5               # laptop microphone: quicker, no wake word
```

- **Laptop mode** cuts the microphone stream into utterances by loudness. It measures the room for a second,
  then a take starts when the sound is 3.5× louder than the room and ends after 0.8 s of quiet. It warns about
  takes that are too short (< 0.7 s), clipped (peak > 98 %) or too quiet (peak < 5 %). Saved to
  `data/real/<speaker>/<phrase>/NN.wav`.
- **Board mode** (`--board`, needs the `home-node-s3-tflite` firmware, with the serial monitor **closed**)
  sends `dump on` over the serial port. After each "Hey Nova" + phrase, the board sends back the exact 3.5 s
  window it classified, base64-encoded (`[dump] begin … [dump] end`), and what it understood. You see
  `✓ the board heard "…" (94%)` and choose Enter = keep, `r` = redo, `q` = stop. Saved to
  `data/real/<speaker>-board/`. This is the best data there is: the real microphone, the real room, the real
  gain and the real timing.
- Takes numbered …4, …9, … (every fifth) are kept back for validation and never trained on.
- Say each take naturally and vary it: louder, softer, faster, slower, nearer, further. Several speakers
  (men, women, young, old) matter more than many takes from one person.

### Step 3: windows and features (`prepare.py`, a few minutes)

```sh
.venv/bin/python prepare.py
```
It turns every clip into one or more **3.5-second windows** (56,000 samples). It makes the training windows
look like what the board will really hear, then computes the **board's own features** for each one.

**a. Collect and split** (`collect()`): every clip gets a class and goes into either `train` or `val`,
never both:

| Source | Class | Validation rule | Augmented copies |
| --- | --- | --- | --- |
| TTS clip *n* | its phrase | `n % 6 == 5` (one variation in six) | 6 |
| real laptop take | its phrase | take number `% 5 == 4`; every take of a speaker folder ending in `-heldout` | 8 |
| real board take | its phrase | the same | 14 + 3 unaugmented (see d) |
| `luganda.py test` sessions | its phrase | always train | 8 |
| Makerere keywords (4,500 picked at random) | `_unknown_` | 15 % at random | 1 |
| Data4Good sentences | `_unknown_` | 15 % at random | 2 (a random 3.5 s of the sentence each time) |
| generated silence / noise | `_silence_` | one in seven | 1,500 windows |

**b. Augment** (`augment()`), applied to every copy of a phrase:
- speed and pitch together, ×0.88–1.12 (resampling),
- room echo half the time: a decaying random impulse response, 80–500 ms long,
- microphone or speaker colour 60 % of the time: a band-pass filter, low edge 60–300 Hz, high edge
  3–7.6 kHz,
- the silence the TTS adds before and after is trimmed first (`trim()`).

**c. Place in a window** (`place()`):
- speech usually starts 0.1–0.8 s into the window, like on the board, which keeps audio from before the
  voice detector fires. A quarter of the time it starts anywhere, so an early or late start still works,
- loudness anywhere from −26 dB to −3 dB (quiet to loud),
- background at a signal-to-noise ratio of 3–35 dB: white, pink, brown noise or 50/100/150 Hz mains hum
  (60 %), or Luganda chatter from the Data4Good half kept for that (40 %).

**d. Board takes**: the window the chip recorded is used as it is, plus shifted 0.1–0.25 s earlier and later
(3 windows), and then 14 augmented copies.

**e. Features** (`features()`): each window goes through **`audio_preprocessor_int8.tflite`**. It's the same
model Espressif's `esp-tflite-micro` (micro_speech) runs on the chip: 30 ms frames every 20 ms, an FFT, a
40-band filter bank, noise suppression (spectral subtraction), automatic gain control (PCAN) and a log. The
output is 40 int8 values per frame, 174 frames per window: a **174 × 40 "picture" of the sound**. The
preprocessor's state is reset before every window, exactly as the firmware does after each wake word.

> **The golden rule:** the model must see the same numbers in training as on the chip. Running the chip's own
> preprocessor model on the laptop (through the `tflite-micro` Python runtime) guarantees it. No C++ port of
> the features has to be kept in step.

It runs on 11 processes and writes `data/features.npz`: `X` (windows × 174 × 40, int8), `y` (class), `split`
and `labels`. The last run made 14,600 training and 2,816 validation windows with TTS only. With the board
takes added, the latest has 3,241 validation windows.

### Step 4: train, shrink, check, export (`train.py`, about 40 minutes for 40 epochs on a CPU)

```sh
.venv/bin/python train.py --epochs 40 | tee train40.log
```

**The network** is a small **DS-CNN** (depthwise-separable convolutional network, the standard design for
keyword spotting on microcontrollers):

```
input 174 × 40 × 1
Conv2D 64 filters, 10×4, stride 2×2 → BatchNorm → ReLU
4 × [ DepthwiseConv 3×3 (stride 2×1 in the first two) → BN → ReLU → Conv 1×1, 64 → BN → ReLU ]
GlobalAveragePooling → Dropout 0.3 → Dense 29
```
25,437 parameters.

**Training:**
- loss: sparse categorical cross-entropy; optimiser: Adam with cosine decay from 0.003 down to 2 % of that,
- batches of 64, shuffled, 40 epochs (about 61 s each on this laptop's CPU),
- **class weights**: there are many more `_unknown_` windows than windows of any one phrase, so each class is
  weighted to count about equally,
- **SpecAugment** while training: in every window, up to 12 frames (240 ms) and up to 6 of the 40 bands are
  blanked out, so the model can't rely on any single moment or frequency.

**Shrinking (quantisation):** the trained float model plus a softmax is converted to a **fully int8**
TensorFlow Lite model: int8 weights, int8 activations, int8 input and output. 400 training windows calibrate
the value ranges. Result: **48,008 bytes**, about 4× smaller and much faster than float on the ESP32-S3.

**Checking:** the **int8** model, the same bytes the chip will run, is evaluated on every validation window.
`model/report.txt` gives:
- overall accuracy, accuracy on command windows, how often one command is taken for another, and how often
  other speech or noise is taken for a command,
- the same at 50 %, 70 % and 85 % confidence thresholds (what `VOICE_KWS_THRESHOLD` trades off),
- per phrase: accuracy and what it was most often confused with.

**Export:** it writes `model/luganda_kws.tflite` and generates
`firmware/home-node-s3-tflite/main/kws_model.h`. That header holds the model bytes, `KWS_LABELS`, the
input/output scale and zero point, and the frame and feature counts. **Never edit it by hand: train again.**

### Step 5: build and flash

```sh
. ~/esp/esp-idf-v5.5/export.sh
cd IEEE/firmware/home-node-s3-tflite
idf.py build
idf.py -p /dev/ttyACM0 flash monitor     # the first time: a full flash (the partition table differs). Ctrl+] quits
idf.py -p /dev/ttyACM0 app-flash monitor # later, after retraining: only the app (the model is inside it)
```

---

## 5. What happens on the chip

[`firmware/home-node-s3-tflite/main/voice.h`](../firmware/home-node-s3-tflite/main/voice.h) and
[`kws.h`](../firmware/home-node-s3-tflite/main/kws.h):

1. **Feed task (core 0):** the INMP441 microphone (I2S: SCK 38, WS 40, SD 42), ×16 gain
   (`VOICE_MIC_GAIN`), goes into Espressif's audio front end (AFE). The AFE runs noise suppression, voice
   activity detection and automatic gain control, in high-performance mode.
2. **Detect task (core 1):** WakeNet listens for **"Hey Nova"** (`DET_MODE_95`, the more sensitive mode).
   When it hears it: one beep, a blue LED, and the matrix face listens.
3. It waits for speech, keeping **1.5 s of audio from before** the voice detector fires, because the
   detector can be over half a second late. If the detector fired early (on a beep or a breath), it records up
   to 2.5 s longer.
4. `speechStart()` finds where the words really begin: the first stretch with at least 140 ms loud in
   260 ms, above 2.5× the room's quietest quarter. It then walks back through short pauses, so a soft first
   sound like the *z* of *zikiza* isn't cut off.
5. The 3.5 s window starts **0.5 s before** that point (`VOICE_LEAD_MS`), as in training (0.1–0.8 s).
   Windows with under 300 ms of speech are ignored as noise.
6. `kws::classify()`: the preprocessor runs 174 times (reset first), its int8 output is re-quantised to the
   model's input scale, and then the DS-CNN runs. Both models' working memory (16 KB + 300 KB) is in PSRAM.
   It takes **about 180 ms**.
7. If the best class is a phrase with **p ≥ 0.50** (`VOICE_KWS_THRESHOLD`), the board acts on it: two
   beeps, the matrix shows the room and the appliance, every open app is told (`by: voice`). It then listens
   4 s more for another command. Otherwise it prints its best guess, shows `?` and goes back to waiting for
   "Hey Nova".

On the serial monitor (115200 baud):
```
[voice] heard "koleeza ettaala mu ffumbiro" (p=0.94; or "koleeza ettaala ku mmeeza" 0.03) in 182 ms
[voice] heard someone, but not a command it knows (best guess "sula bulungi" p=0.41; then "_unknown_" 0.38) in 179 ms
[mic] loudest …   (every 10 s: normal talking should reach 20-60 %)
```
Type `dump on` / `dump off` in the monitor to make it send each window as base64 (that's what
`record.py --board` uses).

---

## 6. How well it works, and what the numbers mean

Latest `model/report.txt` (TTS + 127 board takes from one speaker, 40 epochs):

```
int8 model: 48008 bytes, 25437 parameters
validation windows: 3241; right: 98.4%
commands: 99.1% right; taken for another command: 0.4%
other speech and noise taken for a command: 1.3%
  with a 50% threshold: commands acted on right 99.1%, wrong 0.2%; false alarms on other speech 1.09%
  with a 70% threshold: commands acted on right 98.7%, wrong 0.0%; false alarms on other speech 0.59%
  with a 85% threshold: commands acted on right 97.8%, wrong 0.0%; false alarms on other speech 0.25%
```
The weakest phrase is *sula bulungi* (94.8 %, sometimes taken for other speech).

**Be honest about this number.** Validation is held-out *windows*, but they come from the same synthetic
voice and the same one real speaker the model trained on. It shows the model has learned the phrases. It does
**not** show how it does with a new person in a new room. Only these tell you that:
- `luganda.py board-test` with people the model has never heard (section 7),
- recording a person into a folder ending in `-heldout` (`data/real/visitor-heldout/…`). `prepare.py` never
  trains on it, so the report's per-speaker line for them measures a voice the model has never heard.

The model is best at the voices it was trained on. That's why it understands Keith better than other people.
Section 8 is how to give anyone else the same treatment.

Raising `VOICE_KWS_THRESHOLD` (in `voice.h`) to 0.70 removes almost all wrong actions, at the cost of
asking people to repeat themselves a little more often.

---

## 7. Testing each part

| What | Command | Passes when |
| --- | --- | --- |
| The phrase table parses; what option A "hears" | `cd IEEE/tools/luganda && .venv/bin/python luganda.py phonemes` | every phrase prints, no "no rule for the letter" error |
| Option A on saved clips (no microphone) | `.venv/bin/python luganda.py test --clips clips/synthetic-sw` | prints a hit rate (currently 39/54 = 72 %, avg 97 % when right, 79 % when wrong) |
| Option A, live, on the laptop | `node ../../mock-esp/server.mjs &` then `.venv/bin/python luganda.py listen` | the light you name switches in the app at http://localhost:8080 |
| The data is there and split | `cd ../luganda-kws && .venv/bin/python prepare.py` | the per-class table shows train **and** val counts for every one of the 29 classes |
| The model | `.venv/bin/python train.py` | `report.txt`: commands ≥ 95 % right, other speech taken for a command ≤ 2 % |
| A new voice | `.venv/bin/python enroll.py --speaker <name>` | the report's per-speaker line for `<name>-board` is well above their "before training" hit rate |
| The model on the chip starts | flash, open the monitor | `[kws] Luganda command model: 48008 bytes, 27 phrases, arena … used` at boot; no `AllocateTensors failed` |
| The chip, with you speaking | close the monitor; `cd ../luganda && .venv/bin/python luganda.py board-test --echo --rounds 3` | reports the wake-word hit rate and the command hit rate from the board's serial log |
| The chip, without speaking | `.venv/bin/python luganda.py board-test --clips clips/<session>` | the laptop plays a recorded session at the board (laptop ~50 cm away, volume ~70 %) |
| The app and the board agree on outputs and phrases | `node IEEE/tools/test-commands.mjs` | exit 0 (see `PROJECT_GUIDE.md` for its current failures) |

What the boot log tells you if something is wrong:

| Serial message | Meaning | Fix |
| --- | --- | --- |
| `[voice] no models in the "model" partition` | the WakeNet model wasn't flashed | a full `idf.py flash`, not `app-flash` |
| `[kws] model schema version doesn't match` | `kws_model.h` from a different TFLite version | retrain with `tensorflow-cpu==2.19.*` |
| `[kws] AllocateTensors failed` | the model uses an op `kws.h` doesn't register, or the arena is too small | add the op to `netOps`, or raise `netArena` |
| `[kws] the model's shape isn't what kws_model.h says` | header and model out of step | retrain; don't edit the header |
| `[kws] no PSRAM for the models` | PSRAM is off | the N8R8 module needs octal PSRAM on (`sdkconfig.defaults`) |
| `[mic] loudest` under 10 % while talking | too quiet for the wake word | raise `VOICE_MIC_GAIN` |

---

## 8. Teaching it a new person's voice (`enroll.py`)

The board understands Keith better than other people for one reason: 127 of his takes, recorded through the
board, are in the model's training. `enroll.py` does the same for anyone, in one command, with the board on USB:

```sh
cd IEEE/tools/luganda-kws
.venv/bin/python enroll.py --speaker amina                 # every phrase x 5 takes (~20 min of speaking), then ~10 min
.venv/bin/python enroll.py --speaker amina --only zikiza   # later: top up the phrases it still confuses
```

| Step | What happens | Time |
| --- | --- | --- |
| 1. Record | `record.py --board`: "Hey Nova", the beep, then the phrase it shows. Each take is the exact 3.5 s window the board classified, and it prints what the board understood **before** training. At the end: the person's starting hit rate and the phrases it got wrong, with an offer of 2 more takes of each | ~20 min for 27 × 5 |
| 2. Prepare | `prepare.py` with everything recorded so far, every person included | ~1 min |
| 3. Train | `train.py --finetune`: 8 epochs from the last training's weights (`model/kws.weights.h5`), on all the data, so earlier people aren't forgotten. The first time, or after `phrases.txt` changes, it trains from scratch instead. The report ends with a **per-speaker** line: each person's hit rate on their own held-out takes (every fifth, never trained on) | ~10 min (~50 min from scratch) |
| 4. Flash | `idf.py app-flash` of `home-node-s3-tflite` with the new `kws_model.h` | ~1 min |
| 5. Try it | optional: `luganda.py board-test --rounds 1` | ~3 min |

Notes:
- **Record through the board** (that's all `enroll.py` does). The laptop microphone hears differently.
- 5 takes of each phrase is the default because the fifth is kept back to check the result. `--takes 3` is
  quicker; then there is no "after" number for that person.
- Their recordings stay on the laptop (`data/real/<name>-board/`, not in git). They are voice recordings, so ask
  first. To remove someone: delete their folder and run `enroll.py --speaker <anyone> --no-record`.
- Options: `--no-record` (retrain with what's recorded), `--no-flash`, `--full` (from scratch), `--epochs N`,
  `--port`.

Why not teach it on the board alone, without the laptop? We tried it on paper first. The board would keep a few of
the person's takes and compare new commands against them, using the model's internal 64-number summary of the sound
(its embedding). On a voice the model had never trained on, that picked the right phrase only 28–36 % of the time,
because the model's summary doesn't tell phrases apart for voices it doesn't know. Only training on the voice
fixes that, and training needs TensorFlow on the laptop.

## 9. Making it better, in order of payoff

1. **More real speakers through the board:** `enroll.py --speaker <name>` for everyone who will use it. This is by
   far the biggest gain.
2. **Record in the demo room**, with its noise (fans, people talking).
3. **Reword phrases** that the report confuses with each other: change the distinctive word, not the verb.
4. **Tune `VOICE_KWS_THRESHOLD`** with the report's threshold table and a `board-test`.
5. **More negative data** (SALT, urban noise) if it acts on ordinary conversation.

## 10. The older keyword-spotting project (`1/`)

`1/` is where the team first learned keyword spotting: one-second clips, a log-mel spectrogram computed in
Python **and** ported by hand to C++ (`audio_features.h`, checked by `scripts/test_features.py`), and an
Arduino sketch. `luganda-kws` keeps its ideas (DS-CNN, augmentation, int8, `_silence_`/`_unknown_`). It drops
the hand-written C++ port in favour of the chip's own preprocessor model, and the one-second window in favour
of 3.5 s, because Luganda commands are whole sentences.

## Credits

- Luganda TTS: Meta MMS, `facebook/mms-tts-lug` (CC BY-NC 4.0: fine for this student project, not for a product).
- Luganda keywords: Mukiibi, Babirye, Katumba, Nakatumba-Nabende, Makerere AI Lab, Zenodo 4347308 (CC BY 4.0).
- Luganda sentences: Makerere AI Lab, Data4Good (CC0).
- Wake word, audio front end: Espressif esp-sr. Feature preprocessor: Espressif esp-tflite-micro (Apache 2.0).
