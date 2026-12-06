"""
Train a small keyword-spotting model and export it for the ESP32.

    python scripts/train.py            # default settings
    python scripts/train.py --epochs 60

Reads:   data/<keyword>/*.wav, data/_unknown_/*.wav, data/_background_noise_/*.wav
Writes:  models/kws_model.keras            (full-precision model, for experimenting on the PC)
         models/kws_model_int8.tflite      (8-bit model that runs on the ESP32)
         firmware/esp32_kws/model_data.h   (the .tflite file as a C array)
         firmware/esp32_kws/model_settings.h (labels + feature settings for the firmware)
"""

import argparse
import os
import random
import warnings

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "2")  # hide TensorFlow's internal info spam
warnings.filterwarnings("ignore", category=UserWarning)

import numpy as np
import tensorflow as tf

from kws_common import (
    BACKGROUND_DIR, CLIP_SAMPLES, DATA_DIR, FFT_SIZE, FIRMWARE_DIR, HOP, LOG_EPS, MODELS_DIR,
    N_FRAMES, N_MELS, SAMPLE_RATE, SILENCE_LABEL, UNKNOWN_LABEL, fit_to_one_second, keyword_labels,
    load_wav, log_mel, mel_filterbank,
)

SEED = 42
VAL_FRACTION = 0.1
TEST_FRACTION = 0.1


# ------------------------------------------------------------------ data loading
def load_folder(name):
    return [fit_to_one_second(load_wav(f)) for f in sorted((DATA_DIR / name).glob("*.wav"))]


def split(items, rng):
    items = list(items)
    rng.shuffle(items)
    n_test = max(1, int(len(items) * TEST_FRACTION))
    n_val = max(1, int(len(items) * VAL_FRACTION))
    return items[n_val + n_test:], items[:n_val], items[n_val:n_val + n_test]


def load_background():
    folder = DATA_DIR / BACKGROUND_DIR
    noises = [load_wav(f) for f in sorted(folder.glob("*.wav"))] if folder.exists() else []
    noises = [n for n in noises if len(n) >= CLIP_SAMPLES]
    if not noises:
        print(f"  (no long recordings in data/{BACKGROUND_DIR}/, using synthetic noise)")
        rng = np.random.default_rng(SEED)
        white = rng.normal(0, 0.3, SAMPLE_RATE * 30).astype(np.float32)
        pink = np.cumsum(rng.normal(0, 0.02, SAMPLE_RATE * 30)).astype(np.float32)
        pink -= np.convolve(pink, np.ones(400) / 400, mode="same")
        noises = [white, pink]
    return noises


def random_noise_crop(noises, rng):
    n = noises[rng.integers(len(noises))]
    start = rng.integers(0, len(n) - CLIP_SAMPLES + 1)
    return n[start:start + CLIP_SAMPLES]


def augment(audio, noises, rng):
    """Make a slightly different version of a clip so the model generalises."""
    shift = int(rng.integers(-SAMPLE_RATE // 10, SAMPLE_RATE // 10 + 1))  # +-100 ms
    out = np.roll(audio, shift)
    if shift > 0:
        out[:shift] = 0
    elif shift < 0:
        out[shift:] = 0
    out = out * rng.uniform(0.6, 1.4)
    if rng.random() < 0.8:
        out = out + random_noise_crop(noises, rng) * rng.uniform(0.0, 0.3)
    return np.clip(out, -1.0, 1.0).astype(np.float32)


def make_silence(count, noises, rng):
    clips = [random_noise_crop(noises, rng) * rng.uniform(0.0, 1.0) for _ in range(count)]
    clips[: max(1, count // 10)] = [np.zeros(CLIP_SAMPLES, np.float32)] * max(1, count // 10)
    return clips


def build_dataset(aug_copies):
    rng = np.random.default_rng(SEED)
    py_rng = random.Random(SEED)

    keywords = keyword_labels()
    if not keywords:
        raise SystemExit("No keyword folders with .wav files in data/. See data/README.md")
    labels = [SILENCE_LABEL]
    if any((DATA_DIR / UNKNOWN_LABEL).glob("*.wav")):
        labels.append(UNKNOWN_LABEL)
    else:
        print(f"WARNING: no data/{UNKNOWN_LABEL}/ clips. The model will force every sound into a keyword.")
    labels += keywords
    print("Classes:", labels)

    noises = load_background()
    splits = {"train": ([], []), "val": ([], []), "test": ([], [])}

    per_class_counts = []
    for idx, label in enumerate(labels):
        if label == SILENCE_LABEL:
            continue
        clips = load_folder(label)
        per_class_counts.append(len(clips))
        print(f"  {label:<20} {len(clips)} clips")
        if len(clips) < 5:
            raise SystemExit(f"Class '{label}' has only {len(clips)} clips. You need at least 5 (ideally 200+).")
        for name, part in zip(("train", "val", "test"), split(clips, py_rng)):
            splits[name][0].extend(part)
            splits[name][1].extend([idx] * len(part))

    n_silence = int(np.mean(per_class_counts))
    for name, part in zip(("train", "val", "test"), split(make_silence(n_silence, noises, rng), py_rng)):
        splits[name][0].extend(part)
        splits[name][1].extend([0] * len(part))

    # Augment the training set only (val/test must stay "real")
    train_x, train_y = splits["train"]
    aug_x, aug_y = list(train_x), list(train_y)
    for _ in range(aug_copies):
        aug_x += [augment(a, noises, rng) for a in train_x]
        aug_y += train_y
    splits["train"] = (aug_x, aug_y)

    def to_features(xs, ys):
        return np.stack([log_mel(a) for a in xs])[..., None], np.array(ys, dtype=np.int32)

    print("Computing features...")
    return labels, {k: to_features(*v) for k, v in splits.items()}


# ------------------------------------------------------------------ model
def build_model(n_classes, batch_size=None):
    """Tiny CNN: treats the 49x40 log-mel spectrogram as a small grayscale image."""
    return tf.keras.Sequential([
        tf.keras.layers.Input(shape=(N_FRAMES, N_MELS, 1), batch_size=batch_size),
        tf.keras.layers.Conv2D(16, 3, padding="same", activation="relu"),
        tf.keras.layers.MaxPooling2D(2),
        tf.keras.layers.Conv2D(32, 3, padding="same", activation="relu"),
        tf.keras.layers.MaxPooling2D(2),
        tf.keras.layers.Conv2D(32, 3, padding="same", activation="relu"),
        tf.keras.layers.MaxPooling2D(2),
        tf.keras.layers.Flatten(),
        tf.keras.layers.Dropout(0.3),
        tf.keras.layers.Dense(32, activation="relu"),
        tf.keras.layers.Dense(n_classes, activation="softmax"),
    ])


# ------------------------------------------------------------------ export
def convert_int8(model, n_classes, rep_data):
    def representative():
        for i in range(min(300, len(rep_data))):
            yield [rep_data[i:i + 1]]

    # Same model with the batch size fixed to 1 (the ESP32 handles one clip at a time),
    # so the converter doesn't add dynamic-shape ops that TFLite Micro would also need.
    fixed = build_model(n_classes, batch_size=1)
    fixed.set_weights(model.get_weights())
    converter = tf.lite.TFLiteConverter.from_keras_model(fixed)
    converter.optimizations = [tf.lite.Optimize.DEFAULT]
    converter.representative_dataset = representative
    converter.target_spec.supported_ops = [tf.lite.OpsSet.TFLITE_BUILTINS_INT8]
    converter.inference_input_type = tf.int8
    converter.inference_output_type = tf.int8
    return converter.convert()


def evaluate_tflite(tflite_bytes, x, y):
    interp = tf.lite.Interpreter(model_content=tflite_bytes)
    interp.allocate_tensors()
    inp, out = interp.get_input_details()[0], interp.get_output_details()[0]
    scale, zp = inp["quantization"]
    preds = []
    for sample in x:
        q = np.clip(np.round(sample / scale + zp), -128, 127).astype(np.int8)
        interp.set_tensor(inp["index"], q[None])
        interp.invoke()
        preds.append(int(np.argmax(interp.get_tensor(out["index"])[0])))
    preds = np.array(preds)
    return float(np.mean(preds == y)), preds


def confusion_matrix(y, preds, labels):
    n = len(labels)
    cm = np.zeros((n, n), dtype=int)
    for t, p in zip(y, preds):
        cm[t, p] += 1
    width = max(len(l) for l in labels) + 2
    print("\nConfusion matrix (rows = what was said, columns = what the model guessed):")
    print(" " * width + "".join(f"{i:>5}" for i in range(n)))
    for i, l in enumerate(labels):
        print(f"{l:<{width}}" + "".join(f"{v:>5}" for v in cm[i]) + f"   <- {i}")


def c_array(data, per_line=12, fmt="0x{:02x}"):
    items = [fmt.format(v) for v in data]
    return ",\n".join("  " + ", ".join(items[i:i + per_line]) for i in range(0, len(items), per_line))


def write_headers(tflite_bytes, labels, mean, std):
    FIRMWARE_DIR.mkdir(parents=True, exist_ok=True)
    (FIRMWARE_DIR / "model_data.h").write_text(
        "// AUTO-GENERATED by scripts/train.py - do not edit by hand.\n"
        "#pragma once\n\n"
        f"alignas(16) const unsigned char g_model[] = {{\n{c_array(tflite_bytes)}\n}};\n"
        f"const unsigned int g_model_len = {len(tflite_bytes)};\n"
    )

    fb = mel_filterbank()
    mel_rows = ",\n".join("  {" + ", ".join(f"{v:.8e}f" for v in row) + "}" for row in fb)
    label_list = ", ".join(f'"{l}"' for l in labels)
    (FIRMWARE_DIR / "model_settings.h").write_text(
        "// AUTO-GENERATED by scripts/train.py - do not edit by hand.\n"
        "// These values MUST match the ones used during training.\n"
        "#pragma once\n\n"
        f"constexpr int kSampleRate = {SAMPLE_RATE};\n"
        f"constexpr int kClipSamples = {CLIP_SAMPLES};\n"
        f"constexpr int kFftSize = {FFT_SIZE};\n"
        f"constexpr int kHop = {HOP};\n"
        f"constexpr int kNumFrames = {N_FRAMES};\n"
        f"constexpr int kNumMels = {N_MELS};\n"
        f"constexpr int kNumBins = {FFT_SIZE // 2 + 1};\n"
        f"constexpr float kLogEps = {LOG_EPS:.8e}f;\n"
        f"constexpr float kFeatureMean = {mean:.8e}f;\n"
        f"constexpr float kFeatureStd = {std:.8e}f;\n\n"
        f"constexpr int kNumLabels = {len(labels)};\n"
        f"const char* const kLabels[kNumLabels] = {{{label_list}}};\n"
        "// Labels starting with '_' (silence/unknown) are never reported as detections.\n\n"
        f"const float kMelFilterbank[kNumMels][kNumBins] = {{\n{mel_rows}\n}};\n"
    )


# ------------------------------------------------------------------ main
def main():
    p = argparse.ArgumentParser()
    p.add_argument("--epochs", type=int, default=40)
    p.add_argument("--aug-copies", type=int, default=4, help="augmented copies per training clip")
    p.add_argument("--batch-size", type=int, default=64)
    args = p.parse_args()

    tf.random.set_seed(SEED)
    labels, data = build_dataset(args.aug_copies)
    (x_tr, y_tr), (x_va, y_va), (x_te, y_te) = data["train"], data["val"], data["test"]

    # Normalise features so training is stable. The ESP32 applies the same mean/std.
    mean, std = float(x_tr.mean()), float(x_tr.std())
    x_tr, x_va, x_te = [(x - mean) / std for x in (x_tr, x_va, x_te)]
    print(f"Train {len(x_tr)} | val {len(x_va)} | test {len(x_te)} examples")

    counts = np.bincount(y_tr, minlength=len(labels))
    class_weight = {i: len(y_tr) / (len(labels) * max(c, 1)) for i, c in enumerate(counts)}

    model = build_model(len(labels))
    model.summary()
    model.compile(optimizer=tf.keras.optimizers.Adam(1e-3),
                  loss="sparse_categorical_crossentropy", metrics=["accuracy"])
    model.fit(
        x_tr, y_tr, validation_data=(x_va, y_va), epochs=args.epochs, batch_size=args.batch_size,
        class_weight=class_weight, shuffle=True,
        callbacks=[
            tf.keras.callbacks.EarlyStopping(monitor="val_accuracy", patience=8, restore_best_weights=True),
            tf.keras.callbacks.ReduceLROnPlateau(monitor="val_loss", factor=0.5, patience=4),
        ],
    )

    MODELS_DIR.mkdir(exist_ok=True)
    model.save(MODELS_DIR / "kws_model.keras")
    (MODELS_DIR / "labels.txt").write_text("\n".join(labels) + "\n")

    _, float_acc = model.evaluate(x_te, y_te, verbose=0)
    print(f"\nTest accuracy (float model, PC):   {float_acc:.1%}")

    tflite_bytes = convert_int8(model, len(labels), x_tr[np.random.default_rng(SEED).permutation(len(x_tr))])
    (MODELS_DIR / "kws_model_int8.tflite").write_bytes(tflite_bytes)
    int8_acc, preds = evaluate_tflite(tflite_bytes, x_te, y_te)
    print(f"Test accuracy (int8 model, ESP32): {int8_acc:.1%}")
    confusion_matrix(y_te, preds, labels)

    write_headers(tflite_bytes, labels, mean, std)
    print(f"\nModel size: {len(tflite_bytes) / 1024:.1f} KB")
    print(f"Wrote {FIRMWARE_DIR / 'model_data.h'} and model_settings.h")
    print("Next: open firmware/esp32_kws/esp32_kws.ino in Arduino IDE and upload it.")
    if len(y_te) < 50:
        print("NOTE: the test set is tiny, so these accuracy numbers are not reliable. Record more data.")


if __name__ == "__main__":
    main()
