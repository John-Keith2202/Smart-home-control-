#!/usr/bin/env python3
"""Luganda voice commands for HomeNode: one phrase table (phrases.txt), three uses.

  python luganda.py phonemes        how every phrase will be "heard" (English phonemes)
  python luganda.py esp             write the ESP32 firmware's command list (home-node-s3/main/luganda.h)
  python luganda.py listen          say anything: shows the % for the likeliest phrases, and switches the light in the
                                    app (the mock: node mock-esp/server.mjs; or --node http://homenode.local)
  python luganda.py test            the hit rate: asks for every phrase 3 times in random order, scores each, reports;
                                    saves the clips. test --clips clips/<session> scores a saved session again
  python luganda.py board-test      the same on the ESP32, from its serial log: you speak, or --clips <session> plays
                                    the saved clips through the laptop speakers

How it works (option A): Espressif's on-chip recogniser (MultiNet7) only knows English, but it accepts any phrase
as a string of English phonemes. Luganda spelling is regular, so each phrase is turned into the nearest English
phonemes by the rules below. The laptop test uses PocketSphinx with an English acoustic model and the very same
phonemes: if a phrase is recognised well here, it's a good candidate on the board too (and vice versa).

Setup once:  uv venv .venv && uv pip install --python .venv/bin/python pocketsphinx
Run with:    .venv/bin/python luganda.py listen
"""
import argparse, array, collections, csv, json, math, os, random, re, select, subprocess, sys, tempfile, time, urllib.request, wave

HERE = os.path.dirname(os.path.abspath(__file__))
PHRASES = os.path.join(HERE, "phrases.txt")
ESP_HEADER = os.path.normpath(os.path.join(HERE, "../../firmware/home-node-s3/main/luganda.h"))

# ------------------------------------------------------------------ Luganda spelling → English phonemes (ARPAbet)
# Tune these after listening tests. Luganda has five pure vowels; English has no exact match for e and o.
VOWELS = {"a": "AA", "e": "EH", "i": "IY", "o": "OW", "u": "UW"}
CONSONANTS = {
    "b": "B", "c": "CH", "d": "D", "f": "F", "g": "G", "h": "HH", "j": "JH", "k": "K", "l": "L", "m": "M",
    "n": "N", "p": "P", "r": "L",   # Luganda r and l are one sound (a light tap): English L is the closer of the two
    "s": "S", "t": "T", "v": "V", "w": "W", "y": "Y", "z": "Z",
}
DIGRAPHS = [            # checked before single letters, longest first
    ("ng'", ["NG"]),    # ng' as in "ng'ombe"
    ("ny", ["N", "Y"]), # as in "nyabo"
    ("ky", ["CH"]),     # "eky'okubiri": close to English ch
    ("gy", ["JH"]),     # "ggy": close to English j
    ("sh", ["SH"]),
]

# Espressif's MultiNet alphabet (esp-sr tool/multinet_g2p.py), stress marks dropped
MULTINET = {"AA": "n", "AE": "a", "AH": "c", "AO": "e", "AW": "t", "AY": "i", "B": "B", "CH": "p", "D": "D",
            "DH": "j", "EH": "f", "ER": "k", "EY": "d", "F": "F", "G": "G", "HH": "h", "IH": "g", "IY": "m",
            "JH": "q", "K": "K", "L": "L", "M": "M", "N": "N", "NG": "l", "OW": "b", "OY": "u", "P": "P",
            "R": "R", "S": "S", "SH": "s", "T": "T", "TH": "v", "UH": "w", "UW": "o", "V": "V", "W": "W",
            "Y": "Y", "Z": "Z", "ZH": "r"}

SPECIAL = {"@all", "@good_night", "@good_morning", "@thanks"}


def word_phones(word):
    """One Luganda word → a list of ARPAbet phones."""
    w = word.lower()
    out, i = [], 0
    while i < len(w):
        if w[i] == "'":
            i += 1
            continue
        for g, ph in DIGRAPHS:
            if w.startswith(g, i):
                out += ph
                i += len(g)
                break
        else:
            ch = w[i]
            nxt = w[i + 1] if i + 1 < len(w) else ""
            if ch == nxt and ch in VOWELS or ch == nxt and ch in CONSONANTS:
                i += 1          # long vowel (aa) or doubled consonant (tt): English can't hear the length
                continue
            if ch in VOWELS:
                out.append(VOWELS[ch])
            elif ch in CONSONANTS:
                out.append(CONSONANTS[ch])
            elif ch.isalpha():
                raise ValueError(f'no rule for the letter "{ch}" in "{word}"')
            i += 1
    return out


def token(word):        # the word as the laptop recogniser's dictionary knows it
    return re.sub(r"[^a-z]", "", word.lower())


def load_phrases():
    """[{what, on, text}] from phrases.txt"""
    items = []
    with open(PHRASES, encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            line = line.split("#", 1)[0].strip()
            if not line:
                continue
            parts = [p.strip() for p in line.split("|")]
            what = parts[0]
            if what.startswith("@") and what not in SPECIAL:
                sys.exit(f"phrases.txt line {n}: unknown special \"{what}\" (use {', '.join(sorted(SPECIAL))})")
            if what in ("@good_night", "@good_morning", "@thanks"):
                items.append({"what": what, "on": True, "text": parts[1]})
            else:
                if len(parts) < 3:
                    sys.exit(f"phrases.txt line {n}: needs  what | on phrase | off phrase")
                items.append({"what": what, "on": True, "text": parts[1]})
                items.append({"what": what, "on": False, "text": parts[2]})
    for it in items:
        it["text"] = re.sub(r"\s+", " ", it["text"].lower())
        it["phones"] = [word_phones(w) for w in it["text"].split()]
        it["multinet"] = " ".join("".join(MULTINET[p] for p in ph) for ph in it["phones"])
    return items


# ------------------------------------------------------------------ phonemes / esp
def cmd_phonemes(_args):
    for it in load_phrases():
        label = f'{it["what"]} {"on" if it["on"] else "off"}' if not it["what"] in ("@good_night", "@good_morning", "@thanks") else it["what"]
        print(f'{label:22} {it["text"]}')
        print(f'{"":22}   {" | ".join(" ".join(p) for p in it["phones"])}')
        print(f'{"":22}   ESP: {it["multinet"]}')


def cmd_esp(args):
    items = load_phrases()
    rows = []
    for it in items:
        if len(it["text"]) > 63:
            sys.exit(f'too long for the firmware (63 characters at most): "{it["text"]}"')
        rows.append(f'  {{"{it["what"]}", {"true" if it["on"] else "false"}, "{it["text"]}", "{it["multinet"]}"}},')
    out = args.out or ESP_HEADER
    with open(out, "w", encoding="utf-8") as f:
        f.write("// Luganda voice commands, generated by IEEE/tools/luganda/luganda.py from phrases.txt.\n"
                "// Don't edit: change phrases.txt, run  python luganda.py esp, then build and flash.\n"
                "// phonemes: Espressif's MultiNet alphabet (see luganda.py), so the board doesn't try to spell Luganda as English.\n"
                "#pragma once\n\n"
                "struct LugandaPhrase {\n"
                "  const char* what;      // an output id, or @all, @good_night, @good_morning, @thanks\n"
                "  bool on;\n"
                "  const char* text;      // shown in the app\n"
                "  const char* phonemes;\n"
                "};\n\n"
                "static const LugandaPhrase LUGANDA_PHRASES[] = {\n" + "\n".join(rows) + "\n};\n"
                "static const int LUGANDA_PHRASE_COUNT = sizeof(LUGANDA_PHRASES) / sizeof(LUGANDA_PHRASES[0]);\n")
    print(f"{len(items)} phrases → {os.path.relpath(out)}")


# ------------------------------------------------------------------ audio in and out
RATE, FRAME = 16000, 480            # 30 ms frames


def mic():
    """A raw 16 kHz mono s16le stream from the default microphone (PulseAudio / PipeWire)."""
    for cmd in (["parecord", "--raw", "--format=s16le", "--rate=16000", "--channels=1"],
                ["pw-record", "--rate", "16000", "--channels", "1", "--format", "s16", "-"]):
        try:
            return subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except FileNotFoundError:
            continue
    sys.exit("needs parecord or pw-record")


def rms(frame):
    a = array.array("h", frame)
    return math.sqrt(sum(x * x for x in a) / max(1, len(a)))


class Utterances:
    """Cuts a stream into utterances by loudness: starts when it gets louder than the room, ends after a pause."""
    def __init__(self, stream, max_s=6.0, pause_s=0.7):
        self.stream, self.max_frames, self.pause = stream, int(max_s * 1000 / 30), int(pause_s * 1000 / 30)
        self.floor = None

    def frame(self):
        b = self.stream.read(FRAME * 2)
        if not b or len(b) < FRAME * 2:
            raise EOFError
        return b

    def calibrate(self, seconds=1.0):
        levels = [rms(self.frame()) for _ in range(int(seconds * 1000 / 30))]
        self.floor = max(80.0, sorted(levels)[len(levels) // 2])

    def next(self, give_up_s=None):
        """The next utterance (bytes, with a little lead-in), or None if nothing was said within give_up_s."""
        if self.floor is None:
            self.calibrate()
        lead, waited = collections.deque(maxlen=10), 0
        while True:
            f = self.frame()
            lead.append(f)
            level = rms(f)
            if level > self.floor * 3.0:
                break
            self.floor = 0.98 * self.floor + 0.02 * max(80.0, level)   # follow slow changes in the room
            waited += 1
            if give_up_s and waited * 0.03 > give_up_s:
                return None
        frames, quiet = list(lead), 0
        while len(frames) < self.max_frames and quiet < self.pause:
            f = self.frame()
            frames.append(f)
            quiet = quiet + 1 if rms(f) < self.floor * 2.0 else 0
        return b"".join(frames)


def save_wav(path, audio):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with wave.open(path, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(RATE); w.writeframes(audio)


def load_wav(path):
    with wave.open(path) as w:
        if (w.getframerate(), w.getnchannels(), w.getsampwidth()) != (RATE, 1, 2):
            sys.exit(f"{path}: needs 16 kHz, mono, 16-bit WAV (sox in.wav -r 16000 -c 1 -b 16 out.wav)")
        return w.readframes(w.getnframes())


# ------------------------------------------------------------------ the recogniser
class Scorer:
    """PocketSphinx (English acoustic model) restricted to our phrases, each spelled with its Luganda→English
    phonemes. For one utterance it gives: the phrase it heard, how sure it is (the decoder's posterior probability,
    0-100 %), how sure it is of each word, and the runner-up phrases it considered."""
    def __init__(self, items):
        from pocketsphinx import Decoder
        self.items = items
        self.by_tokens = {" ".join(token(w) for w in it["text"].split()): it for it in items}
        tmp = tempfile.mkdtemp(prefix="luganda-")
        words = {}
        for it in items:
            for w, ph in zip(it["text"].split(), it["phones"]):
                words[token(w)] = ph
        dict_path = os.path.join(tmp, "lg.dict")
        with open(dict_path, "w") as f:
            for w, ph in sorted(words.items()):
                f.write(f"{w} {' '.join(ph)}\n")
        gram = os.path.join(tmp, "lg.gram")
        with open(gram, "w") as f:
            f.write("#JSGF V1.0;\ngrammar lg;\npublic <cmd> = " + " | ".join(self.by_tokens) + ";\n")
        self.dec = Decoder(dict=dict_path, jsgf=gram, samprate=RATE, logfn=os.devnull, bestpath=True)
        self.pad = b"\0" * (2 * RATE * 3 // 10)        # 0.3 s of silence either side, as a live recording has

    def rank(self, audio):
        """→ dict(item or None, percent, words=[(word, %)], others=[item, ...])"""
        d = self.dec
        d.start_utt(); d.process_raw(self.pad + audio + self.pad, full_utt=True); d.end_utt()
        h = d.hyp()
        it = self.by_tokens.get(h.hypstr.strip()) if h else None
        words = [(s.word, 100.0 * s.prob) for s in (d.seg() or []) if not s.word.startswith("<")]
        percent = min((p for _, p in words), default=0.0) if it else 0.0
        others = []
        if it:
            for k, n in enumerate(d.nbest() or []):
                if k > 40 or len(others) >= 2:
                    break
                o = self.by_tokens.get((n.hypstr if hasattr(n, "hypstr") else n.hyp().hypstr).strip())
                if o and o is not it and o not in others:
                    others.append(o)
        return {"item": it, "percent": percent, "words": words, "others": others}


def label(it):
    if it is None:
        return "(nothing)"
    if it["what"] in ("@good_night", "@good_morning", "@thanks"):
        return it["what"][1:]
    return f'{it["what"]} {"on" if it["on"] else "off"}'


def describe(r):
    if not r["item"]:
        return "didn't match any phrase"
    words = " · ".join(f"{w} {p:.0f}" for w, p in r["words"])
    alt = f'   also possible: {"; ".join(o["text"] for o in r["others"])}' if r["others"] else ""
    return f'{r["percent"]:.0f}% sure   [{words}]{alt}'


def act(it, node):
    """Switch what the phrase says, on the node (the mock or the real board)."""
    if not node:
        return ""
    def post(oid, on):
        req = urllib.request.Request(f"{node}/api/outputs/{oid}", data=json.dumps({"on": on}).encode(),
                                     headers={"Content-Type": "application/json"}, method="POST")
        urllib.request.urlopen(req, timeout=3).read()
    try:
        if it["what"] in ("@all", "@good_night"):
            on = it["on"] and it["what"] == "@all"
            state = json.load(urllib.request.urlopen(f"{node}/api/state", timeout=3))
            n = 0
            for o in state.get("outputs", []):
                if o.get("kind") in ("switch", "dimmer") and o["id"] != "fan" and "door" not in o["id"]:
                    post(o["id"], on); n += 1
            return f"→ {n} lights {'on' if on else 'off'}"
        if it["what"].startswith("@"):
            return ""
        post(it["what"], it["on"])
        return f"→ {it['what']} {'on' if it['on'] else 'off'}"
    except Exception as e:
        return f"→ couldn't reach {node}: {e}"


# ------------------------------------------------------------------ listen: say anything, see what it makes of it
def cmd_listen(args):
    items = load_phrases()
    scorer = Scorer(items)
    proc = mic()
    utt = Utterances(proc.stdout)
    print("Measuring the room's noise for a second: stay quiet...")
    utt.calibrate()
    print(f"Listening: say a command (Ctrl+C to stop). "
          f"{'Switching lights on ' + args.node if args.node else 'Not switching anything (--node none).'}\n")
    try:
        while True:
            r = scorer.rank(utt.next())
            it = r["item"]
            if it and r["percent"] >= args.min_percent:
                head = f'"{it["text"]}" {act(it, args.node)}'
            elif it:
                head = f'not sure enough (maybe "{it["text"]}"): ignored'
            else:
                head = "not a command: ignored"
            print(f"[{time.strftime('%H:%M:%S')}] {head}\n           {describe(r)}")
    except (KeyboardInterrupt, EOFError):
        print()
    finally:
        proc.terminate()


# ------------------------------------------------------------------ test: the hit rate
def unique_texts(items):
    seen, out = set(), []
    for it in items:
        if it["text"] not in seen:
            seen.add(it["text"]); out.append(it)
    return out


def report(results, title, out_dir=None):
    """results: [(expected item, recognised item or None, percent, fit, accepted)]"""
    lines = [f"== {title}", ""]
    n = len(results)
    hits = sum(1 for e, r, p, f, a in results if r is e and a)
    top1 = sum(1 for e, r, p, f, a in results if r is e)
    lines.append(f"Hit rate (right phrase, and sure enough to act):  {hits}/{n} = {100 * hits / max(1, n):.0f}%")
    lines.append(f"Right phrase ranked first (whatever the %):        {top1}/{n} = {100 * top1 / max(1, n):.0f}%")
    right = [p for e, r, p, f, a in results if r is e]
    wrong = [p for e, r, p, f, a in results if r is not e and r is not None]
    if right: lines.append(f"Average % when right: {sum(right) / len(right):.0f}%")
    if wrong: lines.append(f"Average % when wrong: {sum(wrong) / len(wrong):.0f}%   (the gap between these two is what a threshold can use)")
    lines += ["", f"{'phrase':58} hits   avg %   heard instead"]
    for it in unique_texts([e for e, *_ in results]):
        rs = [(r, p, a) for e, r, p, f, a in results if e is it]
        h = sum(1 for r, p, a in rs if r is it and a)
        avg = sum(p for r, p, a in rs if r is it) / max(1, sum(1 for r, p, a in rs if r is it))
        miss = collections.Counter(r["text"] if r else "(nothing)" for r, p, a in rs if r is not it)
        lines.append(f'{it["text"][:57]:58} {h}/{len(rs)}   {avg:4.0f}%   ' + "; ".join(f"{t} ×{c}" for t, c in miss.most_common(2)))
    text = "\n".join(lines)
    print("\n" + text)
    if out_dir:
        with open(os.path.join(out_dir, "report.txt"), "w") as f:
            f.write(text + "\n")
        print(f"\n(saved in {os.path.relpath(os.path.join(out_dir, 'report.txt'))})")


def cmd_test(args):
    items = load_phrases()
    scorer = Scorer(items)
    by_text = {it["text"]: it for it in items}
    results = []

    if args.clips:          # saved clips: clips/<session>/manifest.csv
        rows = list(csv.reader(open(os.path.join(args.clips, "manifest.csv"))))
        others, false_accepts = 0, 0
        for name, expected in rows:
            if expected.startswith("OTHER"):     # speech that isn't a command: it should be ignored
                r = scorer.rank(load_wav(os.path.join(args.clips, name)))
                accepted = r["item"] is not None and r["percent"] >= args.min_percent
                others += 1; false_accepts += accepted
                print(f'{"✗ ACTED ON" if accepted else "✓ ignored "} {expected[6:]:34} → {label(r["item"])}  {describe(r)}')
                continue
            if expected == "hey nova" or expected not in by_text:
                continue
            r = scorer.rank(load_wav(os.path.join(args.clips, name)))
            it, p = r["item"], r["percent"]
            accepted = it is not None and p >= args.min_percent
            mark = "✓" if it is by_text[expected] and accepted else ("?" if it is by_text[expected] else "✗")
            print(f'{mark} {expected:45} → {label(it):20} {describe(r)}')
            results.append((by_text[expected], it, p, 0.0, accepted))
        report(results, f"Laptop test on {args.clips}", args.clips)
        if others:
            print(f"Other speech wrongly acted on: {false_accepts}/{others}")
        return

    session = os.path.join(HERE, "clips", (args.speaker or "me") + "-" + time.strftime("%Y%m%d-%H%M"))
    plan = [it for it in unique_texts(items) for _ in range(args.rounds)]
    random.shuffle(plan)
    proc = mic()
    utt = Utterances(proc.stdout)
    manifest = []
    print(f"Hit-rate test: {len(plan)} phrases ({args.rounds} of each), in random order. Clips go to "
          f"{os.path.relpath(session)} (for the board test tomorrow).\nStay quiet for a second...")
    try:
        utt.calibrate()
        if args.wake_takes:
            for k in range(args.wake_takes):
                print(f'\nSay: "Hey Nova"   ({k + 1}/{args.wake_takes}, for the board test)')
                audio = utt.next(give_up_s=8)
                if audio:
                    name = f"wake{k + 1}.wav"; save_wav(os.path.join(session, name), audio); manifest.append((name, "hey nova"))
        for k, it in enumerate(plan, 1):
            print(f'\n[{k}/{len(plan)}] Say: "{it["text"]}"')
            audio = utt.next(give_up_s=8)
            if audio is None:
                print("   (nothing heard: counted as a miss)")
                results.append((it, None, 0.0, 0.0, False))
                continue
            name = f"{k:03d}.wav"
            save_wav(os.path.join(session, name), audio)
            manifest.append((name, it["text"]))
            r = scorer.rank(audio)
            got, p = r["item"], r["percent"]
            accepted = got is not None and p >= args.min_percent
            mark = "✓" if got is it and accepted else ("? right, but not sure enough" if got is it else f'✗ heard "{got["text"]}"' if got else "✗ no phrase matched")
            print(f"   {mark}   {describe(r)}")
            results.append((it, got, p, 0.0, accepted))
    except (KeyboardInterrupt, EOFError):
        print("\n(stopped early)")
    finally:
        proc.terminate()
        if manifest:
            os.makedirs(session, exist_ok=True)
            with open(os.path.join(session, "manifest.csv"), "w", newline="") as f:
                csv.writer(f).writerows(manifest)
    if results:
        report(results, f"Laptop test, {args.speaker or 'me'}", session if manifest else None)


# ------------------------------------------------------------------ board-test: the same, on the ESP32
class Serial:
    """The board's serial log (USB), line by line, without pyserial. Close the IDF monitor first."""
    def __init__(self, port):
        subprocess.run(["stty", "-F", port, "115200", "raw", "-echo"], check=False)
        self.fd = os.open(port, os.O_RDONLY | os.O_NONBLOCK)
        self.buf = b""

    def lines(self, seconds):
        end = time.time() + seconds
        while time.time() < end:
            r, _, _ = select.select([self.fd], [], [], 0.1)
            if r:
                try:
                    self.buf += os.read(self.fd, 4096)
                except BlockingIOError:
                    pass
            while b"\n" in self.buf:
                line, self.buf = self.buf.split(b"\n", 1)
                yield line.decode(errors="replace").strip()

    def wait_for(self, patterns, seconds):
        for line in self.lines(seconds):
            if args_echo:
                print("      |", line)
            for key, pat in patterns.items():
                m = re.search(pat, line)
                if m:
                    return key, m
        return None, None


args_echo = False
HEARD = r'\[voice\] heard "([^"]*)" \(p=([0-9.]+)'


def cmd_board_test(args):
    global args_echo, PHRASES
    args_echo = args.echo
    if args.phrases:                     # another phrase table, e.g. phrases-english.txt for the English build
        PHRASES = os.path.abspath(args.phrases)
    items = load_phrases()
    by_text = {it["text"]: it for it in items}
    ser = Serial(args.port)
    results, wakes, wake_tries = [], 0, 0
    if args.clips:
        rows = list(csv.reader(open(os.path.join(args.clips, "manifest.csv"))))
        wake_clips = [os.path.join(args.clips, n) for n, e in rows if e == "hey nova"]
        plan = [(os.path.join(args.clips, n), e) for n, e in rows if e != "hey nova" and e in by_text]
        if not wake_clips:
            sys.exit("no Hey Nova clips in that session: record some with  test --wake-takes 3")
        print(f"Playing {len(plan)} clips through the speakers to the board. Put the laptop ~50 cm from the microphone.")
    else:
        plan = [(None, it["text"]) for it in unique_texts(items) for _ in range(args.rounds)]
        random.shuffle(plan)
        print(f"Board test: {len(plan)} phrases. Say \"Hey Nova\", wait for the beep, then the phrase.")
    for k, (clip, expected) in enumerate(plan, 1):
        it = by_text[expected]
        print(f'\n[{k}/{len(plan)}] {"Playing" if clip else "Say: Hey Nova ... then"} "{expected}"')
        wake_tries += 1
        if clip:
            subprocess.run(["paplay", random.choice(wake_clips)])
        key, _ = ser.wait_for({"wake": r'\[voice\] "Hey Nova"'}, 4 if clip else 10)
        if key != "wake":
            print("   ✗ the wake word wasn't heard")
            results.append((it, None, 0.0, 0.0, False))
            continue
        wakes += 1
        if clip:
            time.sleep(0.3)
            subprocess.run(["paplay", clip])
        key, m = ser.wait_for({"heard": HEARD, "other": r"not a command it knows", "timeout": r"\[voice\] timeout"}, 8)
        if key == "heard":
            got, p = by_text.get(m.group(1)), float(m.group(2)) * 100
            print(f'   {"✓" if got is it else "✗"}  heard "{m.group(1)}" with p={p:.0f}%')
            results.append((it, got, p, 100.0, True))
        else:
            print("   ✗ " + ("it heard something, but not one of the phrases" if key == "other" else "nothing recognised"))
            results.append((it, None, 0.0, 0.0, False))
        ser.wait_for({"timeout": r"\[voice\] timeout"}, 7)      # let it go back to waiting for the wake word
    print(f"\nWake word: {wakes}/{wake_tries} = {100 * wakes / max(1, wake_tries):.0f}%")
    report(results, "Board test (p = MultiNet's own probability)", args.clips)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("phonemes").set_defaults(fn=cmd_phonemes)
    p = sub.add_parser("esp"); p.add_argument("--out"); p.set_defaults(fn=cmd_esp)

    def recog(p):
        p.add_argument("--min-percent", type=float, default=60,
                       help="act only when it's at least this sure (%%); raise it if it acts on other speech")

    p = sub.add_parser("listen", help="say anything; see the %% for each phrase; switches the mock/board")
    recog(p)
    p.add_argument("--node", default="http://localhost:8080", help="the mock (default), http://homenode.local, or none")
    p.set_defaults(fn=cmd_listen)

    p = sub.add_parser("test", help="hit-rate test on the laptop (live, or --clips a saved session)")
    recog(p)
    p.add_argument("--rounds", type=int, default=3, help="how many times each phrase")
    p.add_argument("--speaker", help="a name for the session folder")
    p.add_argument("--wake-takes", type=int, default=3, help='record this many "Hey Nova" first (for board-test)')
    p.add_argument("--clips", help="score a saved session instead of listening")
    p.set_defaults(fn=cmd_test)

    p = sub.add_parser("board-test", help="hit-rate test on the ESP32 (reads its serial log)")
    p.add_argument("--port", default="/dev/ttyACM0")
    p.add_argument("--clips", help="play a saved session's clips through the speakers, instead of you speaking")
    p.add_argument("--rounds", type=int, default=2)
    p.add_argument("--echo", action="store_true", help="show the board's serial lines too")
    p.add_argument("--phrases", help="phrase table to test (default phrases.txt); phrases-english.txt for the English build")
    p.set_defaults(fn=cmd_board_test)

    args = ap.parse_args()
    if getattr(args, "node", None) == "none":
        args.node = None
    args.fn(args)


if __name__ == "__main__":
    main()
