"""
Check your data/ folder before training: counts per class, bad files, and warnings.

    python scripts/check_dataset.py
"""

import numpy as np
from scipy.io import wavfile

from kws_common import BACKGROUND_DIR, DATA_DIR, SAMPLE_RATE, UNKNOWN_LABEL, keyword_labels, load_wav

MIN_PER_CLASS = 50
GOOD_PER_CLASS = 200


def main():
    if not DATA_DIR.exists():
        raise SystemExit(f"{DATA_DIR} does not exist. Create data/<keyword>/ folders with .wav files.")

    problems = 0
    keywords = keyword_labels()
    folders = keywords + [d for d in (UNKNOWN_LABEL, BACKGROUND_DIR) if (DATA_DIR / d).exists()]
    print(f"{'folder':<22}{'clips':>7}{'avg len':>9}  notes")
    print("-" * 60)
    for name in folders:
        files = sorted((DATA_DIR / name).glob("*.wav"))
        lengths, notes = [], set()
        for f in files:
            try:
                sr, raw = wavfile.read(f)
                audio = load_wav(f)
            except Exception as e:
                print(f"  ! cannot read {f.name}: {e}")
                problems += 1
                continue
            lengths.append(len(audio) / SAMPLE_RATE)
            if sr != SAMPLE_RATE:
                notes.add(f"resampled from {sr} Hz")
            if raw.ndim > 1:
                notes.add("stereo->mono")
            peak = np.max(np.abs(audio)) if len(audio) else 0
            if name != BACKGROUND_DIR and peak < 0.02:
                notes.add("some very quiet")
            if peak > 0.99:
                notes.add("some clipped")
        avg = f"{np.mean(lengths):.2f}s" if lengths else "-"
        if name not in (BACKGROUND_DIR,):
            if len(files) < MIN_PER_CLASS:
                notes.add(f"TOO FEW (< {MIN_PER_CLASS})")
                problems += 1
            elif len(files) < GOOD_PER_CLASS:
                notes.add(f"ok, {GOOD_PER_CLASS}+ is better")
        print(f"{name:<22}{len(files):>7}{avg:>9}  {', '.join(sorted(notes))}")

    print()
    if not keywords:
        print("! No keyword folders found. Add e.g. data/hello/*.wav")
        problems += 1
    if not (DATA_DIR / UNKNOWN_LABEL).exists():
        print(f"! No {UNKNOWN_LABEL}/ folder: the model will think EVERY word is one of your keywords.")
        problems += 1
    if not (DATA_DIR / BACKGROUND_DIR).exists():
        print(f"! No {BACKGROUND_DIR}/ folder: training will use synthetic noise only (worse in real rooms).")
    print("Looks good, run: python scripts/train.py" if problems == 0 else f"{problems} problem(s) found.")


if __name__ == "__main__":
    main()
