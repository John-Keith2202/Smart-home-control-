"""Positive examples: every phrase of ../luganda/phrases.txt spoken by Meta's MMS Luganda TTS (facebook/mms-tts-lug,
CC BY-NC 4.0), in many variations (seed, speed, how much the voice varies). One speaker, so prepare.py adds speed,
pitch, noise and echo; real recordings (record.py) matter most.
    python make_tts.py [--per 60]   →  data/tts/<phrase>/<n>.wav (16 kHz mono)"""
import argparse, os, random, re
import numpy as np, scipy.io.wavfile as wf, torch
from transformers import VitsModel, AutoTokenizer
from phrases import PHRASES, slug

ap = argparse.ArgumentParser(); ap.add_argument('--per', type=int, default=60)
ap.add_argument('--worker', type=int, default=0); ap.add_argument('--workers', type=int, default=1); args = ap.parse_args()
torch.set_num_threads(2 if args.workers > 1 else max(1, os.cpu_count() // 2))
tok = AutoTokenizer.from_pretrained('facebook/mms-tts-lug'); model = VitsModel.from_pretrained('facebook/mms-tts-lug').eval()
mine = [(k, p) for k, p in enumerate(PHRASES) if k % args.workers == args.worker]
for n in range(args.per):                            # variation n of every phrase, then n+1: all phrases grow together
    for k, p in mine:
        d = os.path.join('data', 'tts', slug(p)); os.makedirs(d, exist_ok=True)
        out = os.path.join(d, f'{n:03d}.wav')
        if os.path.exists(out): continue
        rng = random.Random(1234 + 1000 * k + n)     # the same clip whichever worker makes it
        model.speaking_rate = rng.uniform(0.8, 1.25)
        model.noise_scale = rng.uniform(0.45, 0.95)
        model.noise_scale_duration = rng.uniform(0.5, 1.1)
        torch.manual_seed(rng.randrange(1 << 30))
        with torch.no_grad(): w = model(**tok(p, return_tensors='pt')).waveform[0].numpy()
        w = w / max(1e-6, np.abs(w).max()) * 0.8
        wf.write(out, model.config.sampling_rate, (w * 32767).astype(np.int16))
    if n % 10 == 9: print(f'worker {args.worker}: {n + 1} of each', flush=True)
