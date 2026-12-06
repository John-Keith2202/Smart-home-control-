"""
Shared settings and audio helpers used by every script.

IMPORTANT: the feature extraction here (log-mel spectrogram) is re-implemented
in C++ in firmware/esp32_kws/esp32_kws.ino. If you change any number in this
file you MUST retrain, because train.py writes these values into
firmware/esp32_kws/model_settings.h for the ESP32 to use.
"""

import os
from pathlib import Path

import numpy as np
from scipy.io import wavfile
from scipy.signal import resample_poly

# ---------------------------------------------------------------- paths
ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("KWS_DATA_DIR", ROOT / "data"))  # override for experiments
MODELS_DIR = ROOT / "models"
FIRMWARE_DIR = ROOT / "firmware" / "esp32_kws"

# Special folders inside data/ (anything else is treated as a keyword)
BACKGROUND_DIR = "_background_noise_"  # long recordings of room noise
UNKNOWN_LABEL = "_unknown_"            # other words / speech that is NOT a keyword
SILENCE_LABEL = "_silence_"            # generated automatically from background noise

# ---------------------------------------------------------------- audio
SAMPLE_RATE = 16000          # Hz. Speech recognition standard, matches the I2S mic config
CLIP_SAMPLES = SAMPLE_RATE   # every example is exactly 1 second long

# ---------------------------------------------------------------- features
FFT_SIZE = 512               # 32 ms window
HOP = 320                    # 20 ms step between windows
N_MELS = 40                  # frequency bands the model sees
MEL_FMIN = 20.0
MEL_FMAX = 7600.0
LOG_EPS = 1e-6
N_FRAMES = 1 + (CLIP_SAMPLES - FFT_SIZE) // HOP   # = 49 time steps


def load_wav(path):
    """Read a wav file and return float32 mono audio in [-1, 1] at SAMPLE_RATE."""
    sr, audio = wavfile.read(path)
    if audio.dtype == np.int16:
        audio = audio.astype(np.float32) / 32768.0
    elif audio.dtype == np.int32:
        audio = audio.astype(np.float32) / 2147483648.0
    elif audio.dtype == np.uint8:
        audio = (audio.astype(np.float32) - 128.0) / 128.0
    else:
        audio = audio.astype(np.float32)
    if audio.ndim > 1:                       # stereo -> mono
        audio = audio.mean(axis=1)
    if sr != SAMPLE_RATE:
        g = np.gcd(sr, SAMPLE_RATE)
        audio = resample_poly(audio, SAMPLE_RATE // g, sr // g).astype(np.float32)
    return audio


def save_wav(path, audio):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    pcm = np.clip(audio * 32767.0, -32768, 32767).astype(np.int16)
    wavfile.write(path, SAMPLE_RATE, pcm)


def fit_to_one_second(audio):
    """Pad short clips (centered) or keep the loudest 1 s window of long clips."""
    n = len(audio)
    if n == CLIP_SAMPLES:
        return audio
    if n < CLIP_SAMPLES:
        pad = CLIP_SAMPLES - n
        return np.pad(audio, (pad // 2, pad - pad // 2))
    energy = np.convolve(audio ** 2, np.ones(CLIP_SAMPLES, dtype=np.float32), mode="valid")
    start = int(np.argmax(energy[::160]) * 160)
    return audio[start:start + CLIP_SAMPLES]


def hann_window():
    # "Periodic" Hann window. Same formula is used on the ESP32.
    n = np.arange(FFT_SIZE)
    return (0.5 - 0.5 * np.cos(2.0 * np.pi * n / FFT_SIZE)).astype(np.float32)


def mel_filterbank():
    """Triangular mel filters, shape (N_MELS, FFT_SIZE // 2 + 1)."""
    def hz_to_mel(f):
        return 2595.0 * np.log10(1.0 + f / 700.0)

    def mel_to_hz(m):
        return 700.0 * (10.0 ** (m / 2595.0) - 1.0)

    n_bins = FFT_SIZE // 2 + 1
    bin_freqs = np.linspace(0, SAMPLE_RATE / 2, n_bins)
    mel_points = np.linspace(hz_to_mel(MEL_FMIN), hz_to_mel(MEL_FMAX), N_MELS + 2)
    hz_points = mel_to_hz(mel_points)

    fb = np.zeros((N_MELS, n_bins), dtype=np.float32)
    for m in range(N_MELS):
        left, center, right = hz_points[m], hz_points[m + 1], hz_points[m + 2]
        up = (bin_freqs - left) / (center - left)
        down = (right - bin_freqs) / (right - center)
        fb[m] = np.maximum(0.0, np.minimum(up, down))
    return fb


_WINDOW = hann_window()
_MEL_FB = mel_filterbank()


def log_mel(audio):
    """1 s of float audio -> (N_FRAMES, N_MELS) log-mel 'picture' of the sound."""
    frames = np.stack([audio[i * HOP:i * HOP + FFT_SIZE] for i in range(N_FRAMES)])
    spectrum = np.fft.rfft(frames * _WINDOW, n=FFT_SIZE)
    power = (spectrum.real ** 2 + spectrum.imag ** 2).astype(np.float32)
    mel = power @ _MEL_FB.T
    return np.log(mel + LOG_EPS).astype(np.float32)


def keyword_labels():
    """Keyword folders in data/ (sorted so the order is stable)."""
    if not DATA_DIR.exists():
        return []
    return sorted(
        d.name for d in DATA_DIR.iterdir()
        if d.is_dir() and not d.name.startswith("_") and any(d.glob("*.wav"))
    )
