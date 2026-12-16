"""Training data for the Luganda command model: 3.5-second windows, turned into the board's own features.

The features come from audio_preprocessor_int8.tflite, the same model Espressif's esp-tflite-micro runs on the chip
(30 ms frames every 20 ms, 40 int8 values each, with noise suppression and gain control), run here by the
tflite-micro Python runtime: what the model learns from is exactly what the board computes.

Classes: 0 silence/noise, 1 other speech, 2.. the phrases of ../luganda/phrases.txt (phrases.py).
Sources (data/, not in git):
  tts/<phrase>/*.wav          MMS Luganda TTS (make_tts.py)                                  → phrases
  real/<speaker>/<phrase>/*.wav  real people (record.py)                                     → phrases
  ../luganda/clips/*/manifest.csv  sessions recorded with luganda.py test                    → phrases
  makerere_keywords/<kw>/*.raw  Makerere AI Lab Agriculture Keywords (Zenodo 4347308, CC BY 4.0) → other speech
  neg_sentences/*.wav         Makerere AI Lab Data4Good sentences (CC0)                       → other speech
Every clip goes into one split: validation = one TTS variation in six, every fifth real take (NN.wav with NN % 5 == 4), and
every take of a speaker whose folder ends in -heldout (to measure a voice the model has never heard); 15 % of the rest.
Every other real speaker is trained on: that's what makes the board understand them (enroll.py).
Each window also records where it came from (src: tts, other, silence, or the speaker's folder), so train.py can report
how well the model does for each person.
    python prepare.py   →  data/features.npz"""
import csv, glob, json, os, random, sys
from multiprocessing import Pool
import numpy as np, scipy.io.wavfile as wf, scipy.signal as ss
from phrases import PHRASES, slug

HERE = os.path.dirname(os.path.abspath(__file__))
RATE, WIN = 16000, 56000                       # 3.5 s: the longest phrases take ~3 s, slow speakers more
FRAME, STRIDE, FEAT = 480, 320, 40
FRAMES = 1 + (WIN - FRAME) // STRIDE           # 174
LABELS = ['_silence_', '_unknown_'] + PHRASES
AUG_POS, AUG_REAL = 6, 8                       # augmented copies per TTS clip / per real clip
AUG_BOARD = 14                                 # per take recorded through the board (record.py --board): the real thing


# ------------------------------------------------------------------ the board's features
_pre = None
def features(audio):
    """int16[WIN] → int8[FRAMES, FEAT], as the board computes them (state reset per window, as after each wake)."""
    global _pre
    if _pre is None:
        from tflite_micro.python.tflite_micro import runtime
        _pre = runtime.Interpreter.from_file(os.path.join(HERE, 'audio_preprocessor_int8.tflite'))
    _pre.reset()
    out = np.empty((FRAMES, FEAT), np.int8)
    for f in range(FRAMES):
        _pre.set_input(audio[f * STRIDE: f * STRIDE + FRAME].reshape(1, FRAME), 0)
        _pre.invoke()
        out[f] = _pre.get_output(0).reshape(-1)
    return out


# ------------------------------------------------------------------ audio
def load(path):
    if path.endswith('.raw'): return np.fromfile(path, np.int16).astype(np.float32) / 32768
    r, a = wf.read(path)
    a = a.astype(np.float32) / (32768 if a.dtype == np.int16 else 1)
    if a.ndim > 1: a = a.mean(1)
    if r != RATE: a = ss.resample_poly(a, RATE, r)
    return a


def noise(n, rng):
    kind = rng.choice(['white', 'pink', 'brown', 'hum'])
    w = rng.standard_normal(n).astype(np.float32)
    if kind == 'pink': w = ss.lfilter([0.049922, -0.095993, 0.050612, -0.004408], [1, -2.494956, 2.017265, -0.522189], w)
    elif kind == 'brown': w = np.cumsum(w); w -= ss.lfilter([1], [1, -0.995], w)
    elif kind == 'hum': t = np.arange(n) / RATE; w = 0.3 * w + sum(np.sin(2 * np.pi * f * t + rng.uniform(0, 6)) for f in (50, 100, 150))
    return (w / (np.abs(w).max() + 1e-9)).astype(np.float32)


def augment(a, rng, babble):
    """speed/pitch, loudness, echo, microphone colour, background noise or chatter"""
    r = rng.uniform(0.88, 1.12)                                   # speed and pitch together (resampling)
    a = ss.resample_poly(a, 1000, int(1000 * r)).astype(np.float32)
    if rng.random() < 0.5:                                        # room echo: decaying noise impulse response
        rt = rng.uniform(0.08, 0.5); n = int(rt * RATE)
        ir = rng.standard_normal(n) * np.exp(-6.9 * np.arange(n) / n); ir[0] = 1 / rng.uniform(0.3, 1)
        a = ss.fftconvolve(a, ir / np.abs(ir).sum() * 2)[: len(a) + n // 2].astype(np.float32)
    if rng.random() < 0.6:                                        # microphone / speaker colouring
        lo, hi = rng.uniform(60, 300), rng.uniform(3000, 7600)
        a = ss.sosfilt(ss.butter(2, [lo, hi], 'bandpass', fs=RATE, output='sos'), a).astype(np.float32)
    return a


def trim(a, keep=0.04):
    """without the silence before and after (the TTS adds some)"""
    on = np.where(np.abs(a) > 0.03 * (np.abs(a).max() + 1e-9))[0]
    if not len(on): return a
    k = int(keep * RATE); return a[max(0, on[0] - k): on[-1] + k]


def place(a, rng, babble, snr=None, speech=True):
    """into a window, with noise; → int16[WIN]. Speech usually starts 0.1-0.8 s in, as on the board (which keeps
    0.3 s from before the voice detector fires); sometimes anywhere, so a late or early start still works."""
    if len(a) > WIN: a = a[(len(a) - WIN) // 2:][:WIN]
    w = np.zeros(WIN, np.float32)
    room = WIN - len(a)
    if speech and rng.random() < 0.75 and room > int(0.1 * RATE): start = rng.integers(int(0.1 * RATE), min(room, int(0.8 * RATE)) + 1)
    else: start = rng.integers(0, room + 1)
    w[start:start + len(a)] = a
    w *= 10 ** (rng.uniform(-26, -3) / 20) / (np.abs(w).max() + 1e-9)        # quiet to loud
    snr = rng.uniform(3, 35) if snr is None else snr
    bg = noise(WIN, rng) if (babble is None or rng.random() < 0.6) else babble_at(babble, rng)
    p_sig = np.mean(w[start:start + len(a)] ** 2) + 1e-12
    w += bg * np.sqrt(p_sig / (np.mean(bg ** 2) + 1e-12) / 10 ** (snr / 10))
    return np.clip(w * 32767, -32768, 32767).astype(np.int16)


def babble_at(paths, rng):
    a = load(paths[rng.integers(len(paths))])
    if len(a) < WIN: a = np.tile(a, WIN // len(a) + 1)
    s = rng.integers(0, len(a) - WIN + 1); return a[s:s + WIN].astype(np.float32)


# ------------------------------------------------------------------ the clips
def collect():
    items = []                                                    # (path, label, split, copies, src)
    rng = random.Random(42)
    for i, p in enumerate(PHRASES):
        for f in sorted(glob.glob(os.path.join(HERE, 'data', 'tts', slug(p), '*.wav'))):
            n = int(os.path.basename(f)[:3])
            items.append((f, 2 + i, 'val' if n % 6 == 5 else 'train', AUG_POS, 'tts'))
    speakers = sorted(os.listdir(os.path.join(HERE, 'data', 'real'))) if os.path.isdir(os.path.join(HERE, 'data', 'real')) else []
    for k, spk in enumerate(speakers):
        for i, p in enumerate(PHRASES):
            for f in glob.glob(os.path.join(HERE, 'data', 'real', spk, slug(p), '*.wav')):
                take = int(os.path.basename(f)[:2]) if os.path.basename(f)[:2].isdigit() else 0
                items.append((f, 2 + i, 'val' if spk.endswith('-heldout') or take % 5 == 4 else 'train',
                              AUG_BOARD if spk.endswith('-board') else AUG_REAL, spk))
    for man in glob.glob(os.path.join(HERE, '..', 'luganda', 'clips', '*', 'manifest.csv')):
        if 'synthetic' in man: continue
        for name, expected in csv.reader(open(man)):
            if expected in PHRASES:
                items.append((os.path.join(os.path.dirname(man), name), 2 + PHRASES.index(expected), 'train', AUG_REAL,
                              'clips/' + os.path.basename(os.path.dirname(man))))
    kw = sorted(glob.glob(os.path.join(HERE, 'data', 'makerere_keywords', '*', '*.raw')))
    rng.shuffle(kw)
    for f in kw[:4500]: items.append((f, 1, 'val' if rng.random() < 0.15 else 'train', 1, 'other'))
    sent = sorted(glob.glob(os.path.join(HERE, 'data', 'neg_sentences', '*.wav')))
    for f in sent: items.append((f, 1, 'val' if rng.random() < 0.15 else 'train', 2, 'other'))
    return items, sent


def work(job):
    path, label, split, copies, seed, babble, src = job
    rng = np.random.default_rng(seed)
    try: a = load(path)
    except Exception as e: return []
    out = []
    if label >= 2 and os.sep + 'real' + os.sep in path and os.path.basename(os.path.dirname(os.path.dirname(path))).endswith('-board'):
        # a board window: as the chip heard it (its beep, the room, the timing), and nudged 0.1-0.25 s either way
        r = np.clip(a * 32768, -32768, 32767).astype(np.int16)[:WIN]
        for shift in (0, int(rng.integers(1600, 4000)), -int(rng.integers(1600, 4000))):
            w = np.zeros(WIN, np.int16)
            if shift >= 0: w[shift:shift + len(r)] = r[:WIN - shift]
            else: w[:len(r) + shift] = r[-shift:]
            out.append((features(w), label, split, src))
    for c in range(copies):
        if label == 1 and len(a) > WIN:                           # a sentence: a random 3 s of it
            s = rng.integers(0, len(a) - WIN + 1); x = a[s:s + WIN]
        else: x = augment(trim(a), rng, babble) if (label >= 2 or c > 0) else trim(a)
        out.append((features(place(x, rng, babble)), label, split, src))
    return out


def run_job(job):
    if job[0] is None:                                            # silence and noise only
        rng = np.random.default_rng(job[4])
        w = noise(WIN, rng) * 10 ** (rng.uniform(-60, -20) / 20) if rng.random() < 0.7 else babble_at(job[5], rng) * 10 ** (rng.uniform(-50, -30) / 20)
        return [(features(np.clip(w * 32767, -32768, 32767).astype(np.int16)), 0, job[2], 'silence')]
    return work(job)


if __name__ == '__main__':
    os.chdir(HERE)
    items, sent = collect()
    babble = sent[: len(sent) // 2]                               # chatter behind the commands (other half: examples)
    jobs = [(p, l, s, c, 1000 + k, babble, src) for k, (p, l, s, c, src) in enumerate(items)]
    for k in range(1500):                                         # silence and noise only
        jobs.append((None, 0, 'val' if k % 7 == 0 else 'train', 1, 50000 + k, babble, 'silence'))
    counts = {}
    for _, l, s, c, *_ in jobs: counts[(l, s)] = counts.get((l, s), 0) + c
    print(f'{len(jobs)} clips; examples per class (train/val):')
    for l, name in enumerate(LABELS):
        print(f'  {l:2d} {name:42s} {counts.get((l, "train"), 0):5d} {counts.get((l, "val"), 0):4d}')

    speakers = sorted({src for *_, src in items if src not in ('tts', 'other')})
    if speakers:
        print('real speakers:')
        for spk in speakers:
            n = [(s, c) for _, _, s, c, src in items if src == spk]
            print(f'  {spk:30s} {sum(1 for s, _ in n if s == "train"):4d} takes trained on, {sum(1 for s, _ in n if s == "val"):3d} kept for checking')

    X, y, split, src = [], [], [], []
    with Pool(min(11, os.cpu_count() or 1)) as pool:
        for k, res in enumerate(pool.imap_unordered(run_job, jobs, chunksize=8)):
            for f, l, s_, w_ in res: X.append(f); y.append(l); split.append(s_); src.append(w_)
            if k % 2000 == 0: print(f'  {k}/{len(jobs)}', flush=True)
    X, y, split, src = np.stack(X), np.array(y, np.int16), np.array(split), np.array(src)
    np.savez_compressed(os.path.join('data', 'features.npz'), X=X, y=y, split=split, src=src, labels=np.array(LABELS))
    print(f'{len(X)} windows → data/features.npz  ({(split == "train").sum()} train, {(split == "val").sum()} validation)')
