# Luganda voice commands: our own TFLite model

The board's built-in recogniser (MultiNet) only knows English sounds, and spelling Luganda as English sounds didn't
work ("not a command it knows" for every phrase). So this folder trains a small model on Luganda audio itself and the
firmware in `../../firmware/home-node-s3-tflite` runs it with TensorFlow Lite Micro, after "Hey Nova".

```
enroll.py     teach the board a new person's voice, in one command: record through the board, retrain, flash (below)
make_tts.py   the phrases (../luganda/phrases.txt) spoken by Meta's MMS Luganda TTS, 60 variations each → data/tts/
prepare.py    3.5 s windows: speed, pitch, echo, mic colour, noise and Luganda chatter added; turned into the board's
              own features (audio_preprocessor_int8.tflite, run by the tflite-micro runtime) → data/features.npz
train.py      a small DS-CNN, then fully int8 TFLite → model/luganda_kws.tflite, model/report.txt and the firmware's
              main/kws_model.h
phrases.py    the classes: 0 silence/noise, 1 other speech, then every phrase of ../luganda/phrases.txt
record.py     a real speaker says the phrases (laptop mic, or --board: through the board's own microphone) → data/real/
```

## Setup (once)

```sh
cd IEEE/tools/luganda-kws
uv venv .venv --python 3.12
uv pip install --python .venv/bin/python "tensorflow-cpu==2.19.*" tflite-micro numpy scipy soundfile
uv pip install --python .venv/bin/python --index-url https://download.pytorch.org/whl/cpu torch
uv pip install --python .venv/bin/python transformers
```

## Teach it a new voice (enroll.py)

The model understands the voices it was trained on best: it got good at Keith's voice because his takes, recorded
through the board, are in its training. To do the same for anyone else, plug the board into this laptop by USB
(mains off, no serial monitor open) and run:

```sh
.venv/bin/python enroll.py --speaker amina                 # every phrase x 5 takes (~20 min of speaking), then ~10 min
.venv/bin/python enroll.py --speaker amina --only zikiza   # later: top up the phrases it still confuses
```
1. **Record**: "Hey Nova", wait for the beep, then the phrase it shows, through the board's own microphone. For each
   take it prints what the board understood *before* training, and at the end the person's starting hit rate and
   the phrases it got wrong (it offers 2 more takes of each).
2. **Prepare** (`prepare.py`, ~1 min) and **train**: a fine-tune from the last training's weights (~10 min, 8 epochs).
   The first time (no `model/kws.weights.h5` yet), or after `phrases.txt` changed, it trains from scratch (~50 min).
   The report ends with each person's hit rate on their own held-out takes (every fifth take, never trained on).
3. **Flash**: builds `../../firmware/home-node-s3-tflite` with the new model and `app-flash`es it.
4. **Try it** (optional): a short live test with the new model.

Every enrolled person is trained on together, so adding Amina doesn't make it forget Keith. Their recordings stay
on this laptop in `data/real/<name>-board/` (not in git): they are voice recordings, so ask first, and delete
the folder (then train again) if someone wants out. `--no-record` retrains with what's already recorded;
`--no-flash` stops before flashing; `--full` trains from scratch.

A speaker folder ending in `-heldout` (e.g. `data/real/visitor-heldout/`) is never trained on: use it to measure how
the model does for a voice it has never heard.

## Data (in data/, not in git)

| Folder | What | Used as |
| --- | --- | --- |
| `tts/<phrase>/` | `make_tts.py` (MMS TTS, `facebook/mms-tts-lug`, CC BY-NC 4.0). One synthetic speaker | the phrases |
| `../luganda/clips/<speaker>-<date>/` | real people, recorded with `luganda.py test --speaker <name>` | the phrases (8 augmented copies each) |
| `real/<speaker>/<phrase>/*.wav` | `record.py --speaker <name>` (laptop mic), or any other real recordings, 16 kHz | the phrases (8 augmented copies each) |
| `real/<speaker>-board/<phrase>/*.wav` | `record.py --speaker <name> --board`: the 3.5 s windows the board itself heard | the phrases |
| `makerere_keywords/<kw>/*.raw` | Makerere AI Lab, Agriculture Keywords Dataset (Mukiibi, Babirye, Katumba, Nakatumba-Nabende; [Zenodo 4347308](https://zenodo.org/records/4347308), CC BY 4.0): 129 Luganda words, ~40-80 speakers' takes each | "other speech" |
| `neg_sentences/*.wav` | Makerere AI Lab, [Data4Good](https://github.com/AI-Lab-Makerere/Data4Good) validated Luganda sentences (CC0) | "other speech", and chatter behind the commands |

Validation: every sixth TTS variation, every fifth real take, every take of a `-heldout` speaker, 15 % of the rest.
None of it is trained on.

**Real voices matter most.** The TTS is one voice; the model will only be as good on people as the people it has
heard. Get several Luganda speakers (men, women, young, old) to record, then `prepare.py` and `train.py` again:

```sh
.venv/bin/python record.py --speaker keith --board              # through the board: best (close the monitor first)
.venv/bin/python record.py --speaker keith --board --only zikiza  # just the "off" commands
.venv/bin/python record.py --speaker amina --takes 5            # laptop microphone: quicker, no wake word
```
Say each take naturally, and vary it: louder, softer, faster, slower, nearer, further.

Sunbird AI's [SALT](https://huggingface.co/datasets/Sunbird/salt) (Luganda speech, CC BY-SA 4.0) and
[urban noise](https://huggingface.co/datasets/Sunbird/urban-noise-uganda-61k) (CC BY 4.0) are gated: accept their
terms on Hugging Face and log in (`uvx --from huggingface_hub hf auth login`) to add them as "other speech" and noise.

## Run

```sh
.venv/bin/python make_tts.py --per 60          # ~1 h on CPU (--workers N --worker k to split it)
.venv/bin/python prepare.py                    # a few minutes
.venv/bin/python train.py --epochs 40          # prints the validation report, writes the firmware header
```
Then build and flash `../../firmware/home-node-s3-tflite` (its README).
