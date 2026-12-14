# Luganda voice commands (option A)

The board's recogniser (Espressif MultiNet7) only knows English, but it takes any phrase as a string of English
phonemes. Luganda spelling is regular, so `luganda.py` turns each Luganda phrase into the nearest English phonemes.
The laptop test runs the same phonemes through PocketSphinx (also an English acoustic model): a phrase that works
here is a good bet on the board.

Everything comes from **`phrases.txt`**. Have a fluent speaker check it, then edit it freely.

## Today: test on the laptop

```sh
cd IEEE/tools/luganda
.venv/bin/python luganda.py phonemes          # how each phrase is "heard"

node ../../mock-esp/server.mjs &              # the app with a mock board, at http://localhost:8080
.venv/bin/python luganda.py listen            # speak; recognised commands switch the lights in the app
```
Each utterance prints what it heard and how sure it is, word by word:
```
[14:02:11] "koleeza ettaala mu ffumbiro" → kitchen_light on
           94% sure   [koleeza 100 · ettaala 100 · mu 94 · ffumbiro 100]   also possible: koleeza ettaala mu ddiiro
```

**The hit rate:**
```sh
.venv/bin/python luganda.py test --speaker keith     # every phrase 3 times, random order; ~5 minutes
```
It asks for "Hey Nova" 3 times first (kept for the board test), then each phrase. At the end:
- **Hit rate**: right phrase *and* sure enough to act (≥ 60 %, `--min-percent`)
- **Right phrase ranked first**, whatever the %
- **Average % when right / when wrong**: the bigger the gap, the better a threshold can separate them
- per phrase: hits, average %, and what it heard instead (shows which phrases to reword)

The clips and `report.txt` are saved in `clips/<speaker>-<date>/`. Re-score a session after changing
`phrases.txt` or the phoneme rules, without speaking again: `luganda.py test --clips clips/<session>`.
Get several people to run it: one voice isn't a hit rate.

## Tomorrow: on the ESP32

```sh
.venv/bin/python luganda.py esp               # phrases.txt → firmware/home-node-s3/main/luganda.h
cd ../../firmware/home-node-s3 && . ~/esp/esp-idf-v5.5/export.sh && idf.py build flash   # then close any monitor
cd ../../tools/luganda
.venv/bin/python luganda.py board-test                                  # you say "Hey Nova" + each phrase
.venv/bin/python luganda.py board-test --clips clips/<session>          # or: the laptop plays the saved clips
```
The board test reads the board's serial log: wake-word hit rate, command hit rate, and the board's own probability
(`p`) for each. With `--clips`, put the laptop about 50 cm from the microphone, volume around 70 %.
`board.h`: `VOICE_LUGANDA` / `VOICE_ENGLISH` choose the phrase sets.

**Fallback for the demo:** if the board's recognition is poor, the laptop can listen and drive the board over Wi-Fi:
`luganda.py listen --node http://homenode.local`.

## Tuning, in order of payoff
1. **Reword** phrases it confuses (the report's "heard instead" column): change the distinctive word, not the verb.
2. **Phoneme rules** at the top of `luganda.py` (e.g. Luganda e as `EH` or `EY`, r as `L` or `R`); re-score saved clips.
3. `--min-percent`: higher = fewer wrong actions, more ignored commands.
