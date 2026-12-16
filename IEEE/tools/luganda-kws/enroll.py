"""Teach the board a new voice: one command, with the board plugged into this laptop by USB.

    python enroll.py --speaker amina                  every phrase, 5 takes each (~20 min of speaking), then train and flash
    python enroll.py --speaker amina --takes 3        quicker, a little less accurate
    python enroll.py --speaker amina --only zikiza    just the phrases containing "zikiza" (top up what it gets wrong)
    python enroll.py --speaker amina --no-record      train and flash with the takes already recorded

What it does, in order:
  1. record  the person says "Hey Nova", then each phrase, through the board's own microphone (record.py --board). For
             every take it shows what the board understood *before* training: that's this person's starting hit rate.
             Phrases it misheard can be recorded again at the end.
  2. prepare the takes become training windows (prepare.py), with everything already recorded
  3. train   fine-tunes the model from the last training's weights (~8 min); the first time, or after phrases.txt
             changed, a full training (~40 min). The report shows each speaker's hit rate on their own held-out takes.
  4. flash   builds the firmware with the new model and flashes it (app-flash: the model lives in the app)
  5. try it  optional: a short live test (luganda.py board-test) with the new model

Why: the model understands the voices it was trained on. Recording a person through the board, then training on it,
is what makes the board reliable for them (it's how it learned Keith's voice). Their takes stay on this laptop
(data/real/<speaker>-board/, not in git): they're voice recordings, so ask the person first.

Needs: the board running the home-node-s3-tflite firmware, and no serial monitor open (one program at a time).
"""
import argparse, collections, os, random, re, shutil, subprocess, sys, time
from phrases import PHRASES, slug

HERE = os.path.dirname(os.path.abspath(__file__))
FW = os.path.normpath(os.path.join(HERE, '..', '..', 'firmware', 'home-node-s3-tflite'))
PY = sys.executable


def step(n, text):
    print(f'\n{"=" * 78}\n{n}. {text}\n{"=" * 78}', flush=True)


def find_port(port):
    if port: return port
    for p in sorted(os.listdir('/dev')):
        if p.startswith('ttyACM') or p.startswith('ttyUSB'): return '/dev/' + p
    sys.exit('No board found (no /dev/ttyACM*). Plug it in by USB (mains disconnected); if it still doesn\'t appear,\n'
             'hold BOOT, tap RESET, release BOOT, then tap RESET again so it runs the firmware.')


def ask(question, default=True):
    a = input(f'{question} [{"Y/n" if default else "y/N"}] ').strip().lower()
    return default if not a else a.startswith('y')


def run(cmd, **kw):
    print('$ ' + (cmd if isinstance(cmd, str) else ' '.join(cmd)), flush=True)
    r = subprocess.run(cmd, cwd=kw.pop('cwd', HERE), **kw)
    if r.returncode: sys.exit(f'that step failed (exit {r.returncode}): fix it, then run enroll.py again with --no-record')


def summary(kept, title):
    """What the board made of each take while recording: the person's hit rate with the model as it was."""
    if not kept: return []
    right = [h == p and pr >= 0.5 for p, h, pr in kept]
    print(f'\n{title}: the board understood {sum(right)}/{len(kept)} takes = {100 * sum(right) / len(kept):.0f}% '
          '(right phrase, at least 50% sure)')
    by = collections.defaultdict(list)
    for (p, h, pr), ok in zip(kept, right): by[p].append((ok, h))
    missed = [p for p, rs in by.items() if not all(ok for ok, _ in rs)]
    for p in missed:
        heard = collections.Counter(h for ok, h in by[p] if not ok).most_common(1)[0][0]
        print(f'  ✗ {p:42s} {sum(ok for ok, _ in by[p])}/{len(by[p])}   (heard: {heard})')
    return missed


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--speaker', required=True, help='a short name for the person, e.g. amina (their folder name)')
    ap.add_argument('--takes', type=int, default=5, help='takes of each phrase (5: one in five is kept back to check the model)')
    ap.add_argument('--only', help='comma-separated words: only the phrases containing one of them')
    ap.add_argument('--port', help='the board (default: the first /dev/ttyACM*)')
    ap.add_argument('--no-record', action='store_true', help='skip recording: train and flash with what is recorded')
    ap.add_argument('--full', action='store_true', help='train from scratch (~40 min) instead of fine-tuning')
    ap.add_argument('--epochs', type=int, help='training epochs (default 8 fine-tuning, 40 from scratch)')
    ap.add_argument('--no-flash', action='store_true', help="train, but don't build or flash the firmware")
    ap.add_argument('--idf', default=os.path.expanduser('~/esp/esp-idf-v5.5'), help='the ESP-IDF to build with')
    a = ap.parse_args()
    spk = re.sub(r'[^a-z0-9_-]+', '_', a.speaker.lower()).strip('_')
    if not spk: sys.exit('--speaker needs letters or digits')
    if spk.endswith('-board') or spk.endswith('-heldout'): sys.exit('give the plain name: enroll.py adds -board itself')
    words = [w.strip().lower() for w in a.only.split(',')] if a.only else None
    phrases = [p for p in PHRASES if not words or any(w in p for w in words)]
    if not phrases: sys.exit('no phrase matches --only')
    folder = os.path.join(HERE, 'data', 'real', spk + '-board')
    before = sum(len(fs) for _, _, fs in os.walk(folder)) if os.path.isdir(folder) else 0

    # ------------------------------------------------------------------ 1. record
    if not a.no_record:
        import record
        port = find_port(a.port)
        step(1, f'Recording {spk} through the board ({port})')
        print(f'{len(phrases)} phrases x {a.takes} takes = {len(phrases) * a.takes} takes, in random order.\n'
              'For each one: say "Hey Nova", wait for the beep, then the phrase, at the distance you would normally\n'
              'talk to it. Vary it a little: louder, softer, faster, slower, nearer, further. After each take:\n'
              'Enter = keep, r = redo, q = stop (what is recorded so far is kept).')
        if not ask('Ready?'): return
        plan = [p for p in phrases for _ in range(a.takes)]
        random.shuffle(plan)
        ra = argparse.Namespace(port=port)
        kept = record.record_board(ra, spk, plan)
        missed = summary(kept, 'Before training')
        if missed and ask(f'Record 2 more takes of the {len(missed)} phrase(s) it got wrong?'):
            extra = [p for p in missed for _ in range(2)]
            random.shuffle(extra)
            kept += record.record_board(ra, spk, extra)
        if not kept and not before: sys.exit('nothing recorded')
    elif not before:
        sys.exit(f'no takes in {os.path.relpath(folder)}: record first (without --no-record)')
    total = sum(len(fs) for _, _, fs in os.walk(folder))
    print(f'\n{spk}: {total} takes in {os.path.relpath(folder)}')

    # ------------------------------------------------------------------ 2. prepare
    step(2, 'Preparing the training windows (prepare.py, a few minutes)')
    run([PY, 'prepare.py'])

    # ------------------------------------------------------------------ 3. train
    step(3, 'Training (train.py)')
    cmd = [PY, 'train.py'] + ([] if a.full else ['--finetune', '--focus', spk + '-board']) + \
          (['--epochs', str(a.epochs)] if a.epochs else [])
    run(cmd)
    report = open(os.path.join(HERE, 'model', 'report.txt')).read()
    line = next((l for l in report.splitlines() if l.strip().startswith(spk + '-board')), None)
    print(f'\nAfter training, on {spk}\'s own held-out takes: {line.split(None, 1)[1].strip() if line else "(none held out: record 5 takes of a phrase to have one)"}')
    m = re.search(r'with a 50% threshold: .*false alarms on other speech ([\d.]+)%', report)
    if m and float(m.group(1)) > 2.5:
        m70 = re.search(r'with a 70% threshold: .*false alarms on other speech ([\d.]+)%', report)
        print(f'\nNote: it now acts on {m.group(1)}% of other speech (at the firmware\'s 50% threshold; it was about 1%).\n'
              f'Pulling the model towards a new voice can do that. Either record more takes (more data: less of a\n'
              f'pull), or set VOICE_KWS_THRESHOLD to 0.70 in firmware/home-node-s3-tflite/main/voice.h'
              + (f' ({m70.group(1)}% at 70%).' if m70 else '.'))

    # ------------------------------------------------------------------ 4. flash
    if a.no_flash:
        print('\n--no-flash: the new model is in firmware/home-node-s3-tflite/main/kws_model.h; build and flash when ready.')
        return
    port = find_port(a.port)
    step(4, f'Building and flashing the firmware with the new model ({port})')
    if not os.path.exists(os.path.join(a.idf, 'export.sh')): sys.exit(f'no ESP-IDF at {a.idf} (--idf)')
    run(['bash', '-c', f'. "{a.idf}/export.sh" >/dev/null && idf.py -C "{FW}" -p {port} app-flash'])
    print('Flashed. The board restarts with the new model (give it ~10 s to load the speech engine).')

    # ------------------------------------------------------------------ 5. try it
    if ask('\nTry it now: a short live test, you say each phrase once?', default=False):
        time.sleep(8)
        run([PY, os.path.join('..', 'luganda', 'luganda.py'), 'board-test', '--rounds', '1', '--port', port])
    print(f'\nDone. To improve it for {spk} later: python enroll.py --speaker {spk} --only <word it confuses>')


if __name__ == '__main__':
    main()
