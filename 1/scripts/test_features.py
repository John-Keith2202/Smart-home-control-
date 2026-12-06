"""
Check that the ESP32 feature code (firmware/esp32_kws/audio_features.h) produces the
same numbers as the Python training code. Compiles the C++ on your PC with g++.

    python scripts/test_features.py        (run after train.py)
"""

import re
import subprocess
import tempfile
from pathlib import Path

import numpy as np

from kws_common import CLIP_SAMPLES, DATA_DIR, FIRMWARE_DIR, N_FRAMES, N_MELS, SAMPLE_RATE, fit_to_one_second, load_wav, log_mel

HARNESS = r"""
#include <cstdio>
#include <vector>
#include "audio_features.h"
int main(int argc, char** argv) {
  std::vector<int16_t> audio(kClipSamples);
  FILE* f = fopen(argv[1], "rb"); fread(audio.data(), 2, kClipSamples, f); fclose(f);
  static AudioFeatures feat; feat.begin();
  std::vector<float> out(kNumFrames * kNumMels);
  feat.compute(audio.data(), out.data());
  f = fopen(argv[2], "wb"); fwrite(out.data(), 4, out.size(), f); fclose(f);
}
"""


def main():
    settings = (FIRMWARE_DIR / "model_settings.h").read_text()
    mean = float(re.search(r"kFeatureMean = ([^f]+)f", settings).group(1))
    std = float(re.search(r"kFeatureStd = ([^f]+)f", settings).group(1))

    wavs = sorted(p for p in DATA_DIR.glob("[!_]*/*.wav"))
    if wavs:
        audio = fit_to_one_second(load_wav(wavs[0]))
        print(f"Using {wavs[0].relative_to(DATA_DIR)}")
    else:
        t = np.arange(CLIP_SAMPLES) / SAMPLE_RATE
        audio = 0.3 * np.sin(2 * np.pi * (300 + 2000 * t) * t) + 0.01 * np.random.randn(CLIP_SAMPLES)
        print("Using a synthetic test sound")
    pcm = np.clip(audio * 32767, -32768, 32767).astype(np.int16)

    expected = (log_mel(pcm.astype(np.float32) / 32768.0) - mean) / std

    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        (tmp / "harness.cpp").write_text(HARNESS)
        pcm.tofile(tmp / "audio.raw")
        subprocess.run(["g++", "-O2", "-std=c++17", f"-I{FIRMWARE_DIR}", "harness.cpp", "-o", "harness"],
                       cwd=tmp, check=True)
        subprocess.run([str(tmp / "harness"), str(tmp / "audio.raw"), str(tmp / "out.raw")], check=True)
        got = np.fromfile(tmp / "out.raw", dtype=np.float32).reshape(N_FRAMES, N_MELS)

    diff = np.abs(got - expected)
    print(f"max difference {diff.max():.5f}, mean difference {diff.mean():.6f}")
    print("PASS: ESP32 features match training features" if diff.max() < 0.05
          else "FAIL: features differ - the ESP32 will hear things differently than in training")


if __name__ == "__main__":
    main()
