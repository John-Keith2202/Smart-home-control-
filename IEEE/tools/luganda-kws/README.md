# Luganda voice commands: our own TFLite model

The board's built-in recogniser (MultiNet) only knows English sounds, and spelling Luganda as English sounds didn't
work ("not a command it knows" for every phrase). So this folder trains a small model on Luganda audio itself and the
firmware in `../../firmware/home-node-s3-tflite` runs it with TensorFlow Lite Micro, after "Hey Nova".

```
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

## Data (in data/, not in git)

| Folder | What | Used as |
| --- | --- | --- |
| `tts/<phrase>/` | `make_tts.py` (MMS TTS, `facebook/mms-tts-lug`, CC BY-NC 4.0). One synthetic speaker | the phrases |
| `../luganda/clips/<speaker>-<date>/` | real people, recorded with `luganda.py test --speaker <name>` | the phrases (8 augmented copies each) |
| `real/<speaker>/<phrase>/*.wav` | `record.py --speaker <name>` (laptop mic), or any other real recordings, 16 kHz | the phrases (8 augmented copies each) |
| `real/<speaker>-board/<phrase>/*.wav` | `record.py --speaker <name> --board`: the 3.5 s windows the board itself heard | the phrases |
| `makerere_keywords/<kw>/*.raw` | Makerere AI Lab, Agriculture Keywords Dataset (Mukiibi, Babirye, Katumba, Nakatumba-Nabende; [Zenodo 4347308](https://zenodo.org/records/4347308), CC BY 4.0): 129 Luganda words, ~40-80 speakers' takes each | "other speech" |
| `neg_sentences/*.wav` | Makerere AI Lab, [Data4Good](https://github.com/AI-Lab-Makerere/Data4Good) validated Luganda sentences (CC0) | "other speech", and chatter behind the commands |

Validation: every sixth TTS variation, every fifth real take (and one real speaker in five, once there are five),
15 % of the rest. None of it is trained on.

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
