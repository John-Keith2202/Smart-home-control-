# Dos and don'ts for training a voice model for the ESP32

Each rule says **what to do** and **what it implies**, meaning what happens if you follow it
or ignore it.

---

## 1. Choosing the words

| ✅ Do | ❌ Don't |
|---|---|
| Start with **1 to 4 keywords** | Start with 15 words |
| Pick words with **2 or more syllables** that sound **different from each other** ("lights on" vs "music") | Pick short, similar words ("on"/"off", "go"/"no", "light"/"night") |
| Pick words people **don't say all the time** in normal talk | Use "okay", "yes" or "the" as a trigger |

**What it implies:**
- Every extra word adds a way to make mistakes. A tiny model has limited "brain", so 3 words at 95% beats 15 words at 70%.
- Short, similar words have nearly the same spectrogram. The model literally can't tell them apart, and no amount of training fully fixes that.
- Common words cause **false triggers**: the device reacts when you didn't mean it to.

---

## 2. Collecting voice samples (the most important part)

The quality of your data matters **more than anything else**, including the model design.

| ✅ Do | ❌ Don't |
|---|---|
| Record **200+ clips per word** (50 is the bare minimum) | Train on 10 clips and expect it to work |
| Get **many different people**: men, women, kids, different accents | Use only your own voice (unless it's only for you, see below) |
| Vary **speed, tone, loudness, and distance** (30 cm to 3 m) | Say it the exact same way every time |
| Record in the **places the device will live**, with real noise (fan, TV, kitchen) | Record only in a silent room |
| Record some samples **through the ESP32's INMP441 mic** | Train only on laptop/phone mic audio |
| Keep each clip **≈1 s, one word, centered** | Put two words in one clip, or cut the word off |
| **Listen to random clips** before training | Assume every recording is fine |
| Fill **`_unknown_`** with lots of other words and chatter | Skip `_unknown_` |
| Record **`_background_noise_`** (several minutes total) | Leave noise out |

**What it implies:**
- **Only your voice →** the model becomes *speaker-dependent*. It'll work great for you and badly for others. That's fine for a personal project, but it isn't a product.
- **No `_unknown_` class →** the model has never seen "a word that isn't a keyword", so it forces *every* sound into one of your keywords. You get constant false triggers. This is the #1 beginner mistake.
- **Quiet-room-only data →** it works on your desk and fails in the kitchen.
- **Different mic for training vs device →** each mic "colours" sound differently (frequency response, gain, noise). The model can see this as a different sound. Mixing in device-mic recordings fixes most of the PC-vs-device gap.
- **Bad clips (silence labelled as "hello", wrong word) →** the model learns wrong things. A few bad ones are OK, but many will hurt.

---

## 3. Training

| ✅ Do | ❌ Don't |
|---|---|
| Keep **test data separate** (`train.py` does this automatically: 80/10/10) | Judge the model by its accuracy on its own training data |
| Look at the **confusion matrix** | Look only at the single accuracy number |
| Compare **float vs int8 accuracy** (should be within ~1 to 2%) | Skip the int8 check |
| Change **one thing at a time** and retrain | Change five settings at once |
| Run `test_features.py` after any change to feature settings | Edit `kws_common.py` feature numbers and forget to retrain |
| Keep a copy of a model that works (`models/`) before experimenting | Overwrite your only good model |

**What it implies:**
- **Overfitting:** if training accuracy is ~100% but validation/test is much lower, the model *memorised* your clips instead of learning the word. Fix it with more (and more varied) data, not more epochs.
- **High accuracy with a tiny test set means nothing.** With 10 test clips, one mistake = 10%. You need hundreds of clips for numbers you can trust.
- **99% accuracy ≠ 99% good in real life.** Test clips are 1-second clips that are "nicely cut". In real use the model runs 4 times a second, all day, on random sound. Even a 1% false-positive rate = many false triggers per hour. That's why the firmware averages predictions and uses a threshold and cooldown.
- The feature settings (sample rate, FFT size, hop, mel bands) are a **contract** between training and firmware. Break it and the model gets garbage.

---

## 4. Running on the ESP32

| ✅ Do | ❌ Don't |
|---|---|
| Use an **ESP32-S3** if you can | Expect a plain ESP32 to run big models |
| Power the INMP441 from **3.3 V** | Connect it to 5 V |
| **Tune the mic level** (`kPrintLevels`) | Leave the default and wonder why nothing is detected |
| Tune `kDetectThreshold` **in the real environment** | Set it to 0.5 "so it detects more" |
| Keep the model small (about 50 KB now) | Add huge layers. You'll run out of RAM and it will be slow |
| Treat a detection as a **hint**, and confirm important actions | Use it to unlock doors, control heaters/mains power, or anything safety-critical without a second check |

**What it implies:**
- **Threshold tradeoff:** higher threshold = fewer false triggers but more missed words. Lower = the opposite. There is no setting that is perfect for both, so pick what's worse for *your* use (a light toggling by accident vs having to repeat yourself).
- **Memory:** a plain ESP32 has ~320 KB of usable RAM. Audio buffer (32 KB) + model working memory + features fit easily now, but a 10× bigger model won't.
- **Speed:** the firmware prints how many ms each run takes. It must stay well under 250 ms or it will miss audio.
- **Security:** anyone (or a TV, or a recording) can say your keyword. Keyword spotting does **not** know *who* is speaking. This is not voice authentication.

---

## 5. Privacy, consent, and licences

| ✅ Do | ❌ Don't |
|---|---|
| **Ask permission** before recording other people, and tell them what it's for | Secretly record friends/family/coworkers |
| Keep voice recordings private (don't push `data/` to a public GitHub) | Upload other people's voices publicly |
| Check the **licence** of any dataset you download (Speech Commands is CC-BY 4.0: credit it) | Use random YouTube audio |
| Delete someone's clips if they ask | |

**What it implies:**
- Voice is personal data. In many countries (for example under the EU's GDPR and similar data-protection laws elsewhere) recording and storing it without consent can be illegal.
- **The nice part of this design:** everything runs on the ESP32. No audio is sent anywhere, and the device only keeps the last 1 second in memory. That's a real privacy advantage over cloud assistants, so keep it that way if you add Wi-Fi.

---

## 6. What to do: a checklist

1. [ ] Read README.md section 1 (how it works)
2. [ ] Buy/get an ESP32(-S3) + INMP441 and wire it up
3. [ ] Choose 1 to 3 distinct, multi-syllable keywords
4. [ ] Record 100+ clips of each keyword (several people, several places)
5. [ ] Record 100+ `_unknown_` clips (other words, chatter) and 2+ minutes of background noise
6. [ ] `python scripts/check_dataset.py` → fix any warnings
7. [ ] `python scripts/train.py` → look at accuracy and the confusion matrix
8. [ ] `python scripts/test_features.py` → PASS
9. [ ] Upload the sketch, tune `kMicShift`, then `kDetectThreshold`
10. [ ] Use it for a day and note mistakes. Record more data for the cases that fail (especially through the ESP32 mic) and retrain
11. [ ] Only then add more keywords or real actions (relays, LEDs, MQTT...)

---

## 7. Glossary

| Term | Meaning |
|---|---|
| **Keyword spotting (KWS)** | Detecting a small set of fixed words, not general speech |
| **Sample rate** | Audio measurements per second (16 000 Hz here) |
| **Spectrogram / log-mel** | A time × frequency "image" of sound, what the model actually sees |
| **FFT** | Math that splits a sound slice into its frequencies |
| **CNN** | Convolutional neural network, good at finding patterns in images |
| **Epoch** | One full pass through the training data |
| **Augmentation** | Making extra training examples by modifying existing ones (shift, volume, noise) |
| **Overfitting** | Memorising the training data instead of learning the general pattern |
| **Validation / test set** | Clips held back to measure honestly how well the model does on new audio |
| **Confusion matrix** | Table of "what was said" vs "what the model guessed" |
| **Quantisation (int8)** | Storing the model with 8-bit integers instead of 32-bit floats: 4× smaller, faster |
| **TFLite Micro** | TensorFlow's tiny runtime for microcontrollers |
| **Tensor arena** | The block of RAM TFLite Micro uses for the model's working data |
| **False positive / false negative** | Triggered when it shouldn't / missed when it should |
| **Threshold** | Minimum confidence before a detection is reported |
