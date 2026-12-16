"""Train the Luganda command model on data/features.npz (prepare.py), convert it to a fully int8 TFLite model, and
write it for the firmware.
    python train.py [--epochs 40]           from scratch (~40 min on a laptop CPU)
    python train.py --finetune [--epochs 8] from the last training's weights, on the data as it is now (~8 min): after
                                            adding a new voice (enroll.py). Falls back to from-scratch if the phrases
                                            changed or there are no weights yet.
→ model/luganda_kws.tflite, model/report.txt, model/kws.weights.h5 + kws_labels.json (for --finetune), and
  ../../firmware/home-node-s3-tflite/main/kws_model.h"""
import argparse, json, os, sys
import numpy as np, tensorflow as tf

HERE = os.path.dirname(os.path.abspath(__file__))
FW_HEADER = os.path.join(HERE, '..', '..', 'firmware', 'home-node-s3-tflite', 'main', 'kws_model.h')


def build(frames, feat, classes, width=64):
    i = tf.keras.Input((frames, feat, 1))
    x = tf.keras.layers.Conv2D(width, (10, 4), strides=(2, 2), padding='same', use_bias=False)(i)
    x = tf.keras.layers.BatchNormalization()(x); x = tf.keras.layers.ReLU()(x)
    for k in range(4):                                       # depthwise-separable blocks (DS-CNN)
        x = tf.keras.layers.DepthwiseConv2D((3, 3), strides=(2, 1) if k < 2 else (1, 1), padding='same', use_bias=False)(x)
        x = tf.keras.layers.BatchNormalization()(x); x = tf.keras.layers.ReLU()(x)
        x = tf.keras.layers.Conv2D(width, 1, use_bias=False)(x)
        x = tf.keras.layers.BatchNormalization()(x); x = tf.keras.layers.ReLU()(x)
    x = tf.keras.layers.GlobalAveragePooling2D()(x)
    x = tf.keras.layers.Dropout(0.3)(x)
    return tf.keras.Model(i, tf.keras.layers.Dense(classes)(x))


def spec_augment(x, y):                                      # mask a few frames and channels while training
    f = tf.random.uniform([], 0, 12, tf.int32); f0 = tf.random.uniform([], 0, tf.shape(x)[0] - f, tf.int32)
    c = tf.random.uniform([], 0, 6, tf.int32); c0 = tf.random.uniform([], 0, tf.shape(x)[1] - c, tf.int32)
    mt = tf.concat([tf.ones([f0, 1]), tf.zeros([f, 1]), tf.ones([tf.shape(x)[0] - f0 - f, 1])], 0)
    mc = tf.concat([tf.ones([1, c0]), tf.zeros([1, c]), tf.ones([1, tf.shape(x)[1] - c0 - c])], 1)
    m = (mt * mc)[..., None]
    return x * m + tf.reduce_mean(x) * (1 - m), y


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--epochs', type=int, help='default: 40 from scratch, 8 with --finetune')
    ap.add_argument('--finetune', action='store_true', help="start from the last training's weights (model/kws.weights.h5)")
    ap.add_argument('--out', default=os.path.join(HERE, 'model'), help='where the model, report and weights go')
    ap.add_argument('--header', default=FW_HEADER, help="the firmware's kws_model.h ('none': don't write it)")
    ap.add_argument('--focus', help="a speaker folder (e.g. amina-board) whose windows weigh as much as --focus-share of "
                                    "the training: a newly enrolled voice is a handful of windows among thousands")
    ap.add_argument('--focus-share', type=float, default=0.25)
    args = ap.parse_args()
    d = np.load(os.path.join(HERE, 'data', 'features.npz'))
    X = d['X'].astype(np.float32)[..., None]; y = d['y'].astype(np.int64); split = d['split']; labels = list(d['labels'])
    tr, va = split == 'train', split == 'val'
    classes = len(labels)
    # classes are uneven (many "other speech" windows): weight them so each counts about the same
    counts = np.bincount(y[tr], minlength=classes)
    cw = np.array([len(y[tr]) / (classes * max(1, c)) for c in counts], np.float32)
    sw = cw[y[tr]]                                           # per-window weight: its class's
    if args.focus:
        if 'src' not in d.files: sys.exit('--focus needs features.npz from the current prepare.py: run it again')
        f = d['src'][tr] == args.focus
        if not f.any(): sys.exit(f'--focus {args.focus}: no training windows from that speaker in features.npz')
        share = sw[f].sum() / sw.sum()
        if share < args.focus_share:                         # their windows count more, until they are that share
            sw[f] *= args.focus_share * (sw.sum() - sw[f].sum()) / ((1 - args.focus_share) * sw[f].sum())
        print(f'focus on {args.focus}: {f.sum()} training windows, {share:.1%} of the weight → {sw[f].sum() / sw.sum():.0%}')
    print(f'{tr.sum()} training windows, {va.sum()} validation, {classes} classes')

    model = build(X.shape[1], X.shape[2], classes)
    model.summary(print_fn=lambda s: None)
    print(f'{model.count_params()} parameters')
    weights, labels_file = os.path.join(args.out, 'kws.weights.h5'), os.path.join(args.out, 'kws_labels.json')
    lr = 3e-3
    if args.finetune:
        saved = json.load(open(labels_file)) if os.path.exists(labels_file) else None
        if not os.path.exists(weights) or saved is None:
            print('no weights from an earlier training (model/kws.weights.h5): training from scratch'); args.finetune = False
        elif saved != {'labels': labels, 'frames': int(X.shape[1]), 'features': int(X.shape[2])}:
            print('the phrases or the features changed since the last training: training from scratch'); args.finetune = False
        else:
            model.load_weights(weights); lr = 1e-3
            print(f'fine-tuning from {os.path.relpath(weights)}')
    args.epochs = args.epochs or (8 if args.finetune else 40)
    steps = int(np.ceil(tr.sum() / 64)) * args.epochs
    opt = tf.keras.optimizers.Adam(tf.keras.optimizers.schedules.CosineDecay(lr, steps, alpha=0.02))
    model.compile(opt, tf.keras.losses.SparseCategoricalCrossentropy(from_logits=True), metrics=['accuracy'])
    ds_tr = (tf.data.Dataset.from_tensor_slices((X[tr], y[tr], sw)).shuffle(20000)
             .map(lambda x, y_, w: (*spec_augment(x, y_), w)).batch(64).prefetch(2))
    ds_va = tf.data.Dataset.from_tensor_slices((X[va], y[va])).batch(256)
    model.fit(ds_tr, validation_data=ds_va, epochs=args.epochs, verbose=2)
    os.makedirs(args.out, exist_ok=True)
    model.save_weights(weights)
    json.dump({'labels': labels, 'frames': int(X.shape[1]), 'features': int(X.shape[2])}, open(labels_file, 'w'))

    # fully int8, for TFLite Micro: int8 in (the preprocessor's own values), int8 out
    def rep():
        for k in np.random.default_rng(0).choice(np.where(tr)[0], 400, replace=False): yield [X[k:k + 1]]
    full = tf.keras.Sequential([model, tf.keras.layers.Softmax()])
    conv = tf.lite.TFLiteConverter.from_keras_model(full)
    conv.optimizations = [tf.lite.Optimize.DEFAULT]; conv.representative_dataset = rep
    conv.target_spec.supported_ops = [tf.lite.OpsSet.TFLITE_BUILTINS_INT8]
    conv.inference_input_type = tf.int8; conv.inference_output_type = tf.int8
    tfl = conv.convert()
    open(os.path.join(args.out, 'luganda_kws.tflite'), 'wb').write(tfl)

    # the int8 model on the validation windows: this is what the board will do
    it = tf.lite.Interpreter(model_content=tfl); it.allocate_tensors()
    inp, out = it.get_input_details()[0], it.get_output_details()[0]
    s_in, z_in = inp['quantization']; s_out, z_out = out['quantization']
    pred, conf = [], []
    for k in np.where(va)[0]:
        q = np.clip(np.round(X[k:k + 1] / s_in + z_in), -128, 127).astype(np.int8)
        it.set_tensor(inp['index'], q); it.invoke()
        p = (it.get_tensor(out['index'])[0].astype(np.float32) - z_out) * s_out
        pred.append(int(p.argmax())); conf.append(float(p.max()))
    pred, conf, yt = np.array(pred), np.array(conf), y[va]
    lines = [f'int8 model: {len(tfl)} bytes, {model.count_params()} parameters',
             f'validation windows: {len(yt)}; right: {np.mean(pred == yt):.1%}']
    cmd = yt >= 2
    lines.append(f'commands: {np.mean(pred[cmd] == yt[cmd]):.1%} right; taken for another command: {np.mean((pred[cmd] >= 2) & (pred[cmd] != yt[cmd])):.1%}')
    lines.append(f'other speech and noise taken for a command: {np.mean(pred[~cmd] >= 2):.1%}')
    for th in (0.5, 0.7, 0.85):
        acc = (pred >= 2) & (conf >= th)
        lines.append(f'  with a {th:.0%} threshold: commands acted on right {np.mean(acc[cmd] & (pred[cmd] == yt[cmd])):.1%}, wrong {np.mean(acc[cmd] & (pred[cmd] != yt[cmd])):.1%}; false alarms on other speech {np.mean(acc[~cmd]):.2%}')
    lines.append('per class (right / count, most confused with):')
    for c in range(classes):
        m = yt == c
        if not m.any(): continue
        wrong = np.bincount(pred[m][pred[m] != c], minlength=classes)
        lines.append(f'  {labels[c]:42s} {np.mean(pred[m] == c):6.1%} of {m.sum():4d}' + (f'   → {labels[wrong.argmax()]} ({wrong.max()})' if wrong.any() else ''))
    if 'src' in d.files:                                     # each real person's held-out takes (prepare.py: NN % 5 == 4)
        src = d['src'][va]
        people = sorted({s for s in src if s not in ('tts', 'other', 'silence')})
        if people:
            lines.append('per speaker (their takes kept for checking; commands acted on at the 50% threshold):')
            for s in people:
                m = src == s
                lines.append(f'  {s:42s} {np.mean((pred[m] == yt[m]) & (conf[m] >= 0.5)):6.1%} of {m.sum():4d} windows')
    report = '\n'.join(lines); print(report)
    open(os.path.join(args.out, 'report.txt'), 'w').write(report + '\n')
    if args.header == 'none': return

    # for the firmware: the model, its labels, and its input/output quantization
    os.makedirs(os.path.dirname(args.header), exist_ok=True)
    with open(args.header, 'w') as f:
        f.write('// The Luganda command model, made by IEEE/tools/luganda-kws/train.py. Don\'t edit: train again.\n#pragma once\n#include <stdint.h>\n\n')
        f.write(f'static const int KWS_FRAMES = {X.shape[1]}, KWS_FEATURES = {X.shape[2]}, KWS_CLASSES = {classes};\n')
        f.write(f'static const float KWS_IN_SCALE = {s_in!r}f; static const int KWS_IN_ZERO = {z_in};\n')
        f.write(f'static const float KWS_OUT_SCALE = {s_out!r}f; static const int KWS_OUT_ZERO = {z_out};\n')
        f.write('static const char* const KWS_LABELS[] = {' + ', '.join('"' + l + '"' for l in labels) + '};\n\n')
        f.write(f'alignas(16) static const unsigned char KWS_MODEL[{len(tfl)}] = {{\n')
        for k in range(0, len(tfl), 16): f.write('  ' + ', '.join(f'0x{b:02x}' for b in tfl[k:k + 16]) + ',\n')
        f.write('};\n')
    print(f'→ {os.path.relpath(args.out)}/luganda_kws.tflite and {os.path.relpath(args.header)}')


if __name__ == '__main__':
    main()
