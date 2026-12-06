"""
Record training samples with your computer's microphone.

Examples:
    python scripts/record_samples.py --label hello -n 50       # 50 clips of "hello"
    python scripts/record_samples.py --label _unknown_ -n 50   # other random words
    python scripts/record_samples.py --noise --seconds 60      # 60 s of room noise

Each keyword clip is saved as data/<label>/<label>_<timestamp>.wav (16 kHz, mono, 1 s).
"""

import argparse
import time

import numpy as np

from kws_common import BACKGROUND_DIR, DATA_DIR, SAMPLE_RATE, fit_to_one_second, save_wav

try:
    import sounddevice as sd
except OSError as e:  # PortAudio missing
    raise SystemExit(f"sounddevice could not load PortAudio ({e}).\n"
                     "Install it first, e.g. on Arch: sudo pacman -S portaudio")


def record(seconds):
    audio = sd.rec(int(seconds * SAMPLE_RATE), samplerate=SAMPLE_RATE, channels=1, dtype="float32")
    sd.wait()
    return audio[:, 0]


def record_keyword(label, count):
    out_dir = DATA_DIR / label
    print(f"\nRecording {count} clips for '{label}' into {out_dir}")
    print("After 'GO', say the word ONCE. Vary your tone, speed and distance.")
    print("Press Ctrl+C to stop early.\n")
    saved = 0
    try:
        for i in range(count):
            input(f"[{i + 1}/{count}] Press Enter, then speak...")
            print("   GO")
            # record 1.5 s and keep the loudest 1 s, so early/late speech isn't cut off
            audio = fit_to_one_second(record(1.5))
            peak = float(np.max(np.abs(audio)))
            if peak < 0.02:
                print("   too quiet, skipped (move closer or raise mic volume)")
                continue
            if peak > 0.99:
                print("   clipped (too loud), skipped")
                continue
            path = out_dir / f"{label}_{time.strftime('%Y%m%d_%H%M%S')}_{i:03d}.wav"
            save_wav(path, audio)
            saved += 1
            print(f"   saved {path.name} (peak {peak:.2f})")
    except KeyboardInterrupt:
        print()
    print(f"\nDone: {saved} clips saved for '{label}'.")


def record_noise(seconds):
    out_dir = DATA_DIR / BACKGROUND_DIR
    print(f"Recording {seconds} s of background noise. Stay quiet (or let the room be "
          "as it normally is: fan, TV, street...).")
    audio = record(seconds)
    path = out_dir / f"noise_{time.strftime('%Y%m%d_%H%M%S')}.wav"
    save_wav(path, audio)
    print(f"Saved {path}")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--label", help="keyword folder name, e.g. hello, light_on, _unknown_")
    p.add_argument("-n", "--count", type=int, default=30, help="number of clips to record")
    p.add_argument("--noise", action="store_true", help="record background noise instead")
    p.add_argument("--seconds", type=int, default=60, help="noise recording length")
    p.add_argument("--list-devices", action="store_true")
    args = p.parse_args()

    if args.list_devices:
        print(sd.query_devices())
    elif args.noise:
        record_noise(args.seconds)
    elif args.label:
        record_keyword(args.label, args.count)
    else:
        p.print_help()


if __name__ == "__main__":
    main()
