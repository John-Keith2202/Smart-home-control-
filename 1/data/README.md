# Put your voice samples here

```
data/
├── hello/                  <- one folder per word you want recognised (folder name = label)
│   ├── hello_001.wav
│   └── ...
├── light_on/               <- another keyword (use_underscores, no spaces)
├── _unknown_/              <- OTHER words and talking that are NOT keywords (very important)
└── _background_noise_/     <- long recordings (30 s+) of your room: fan, TV, street, silence
```

## Rules for the files

| What | Value |
|---|---|
| Format | `.wav` |
| Length | about 1 second, with the word roughly in the middle. Longer clips are allowed: the loudest 1 s is kept |
| Sample rate | 16 000 Hz mono is best. Other rates and stereo are converted automatically |
| How many | at least 50 per keyword. 200 to 500+ is much better |
| Unknown | about as many clips as one keyword, from as many different words as you can |

- Folders starting with `_` are special. Every other folder is treated as a keyword.
- `_silence_` is created automatically from `_background_noise_`, so don't make that folder yourself.
- Don't put the same recording in two folders.

## Ways to fill these folders

1. Record with your computer: `python scripts/record_samples.py --label hello -n 50`
2. Copy in recordings from your phone (convert to `.wav` first, for example with Audacity or `ffmpeg -i in.m4a -ar 16000 -ac 1 out.wav`)
3. Use the free [Google Speech Commands dataset](https://www.tensorflow.org/datasets/catalog/speech_commands) (CC-BY 4.0). It has thousands of clips of 35 words. Copy some of its folders into `_unknown_`, and its `_background_noise_` folder in here.

Check everything with `python scripts/check_dataset.py`.
