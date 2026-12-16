"""Record a real speaker saying the commands, for training (prepare.py picks them up from data/real/).

    python record.py --speaker keith                     # every phrase, 5 takes each, in random order
    python record.py --speaker keith --only zikiza       # just the phrases containing "zikiza"
    python record.py --speaker keith --takes 8 --only "zikiza,ekiwujjo"
    python record.py --speaker keith --board --only zikiza   # through the board's own microphone (best)

--board: close the serial monitor first. For each take you say "Hey Nova", wait for the beep, then the phrase;
the board sends the exact 3.5 s it heard (what the model sees on the chip) and says what it understood. Those
takes go to data/real/<speaker>-board/. Without --board, the laptop's microphone is used (quicker, no wake word).

It prompts one phrase at a time: say it once, naturally, at the distance you'd talk to the board. It cuts the
take where you stop (after a short pause) and saves it as data/real/<speaker>/<phrase>/<NN>.wav.
Keys after each take: Enter = keep and go on,  r = redo it,  q = stop (what's recorded is kept).
Vary it a little between takes: louder, softer, faster, slower, a step nearer or further. That's what helps.
Takes numbered ..4, ..9, .. (every fifth) are kept for checking the model, not for training it."""
import argparse, array, base64, collections, glob, math, os, random, re, subprocess, sys, time, wave
from phrases import PHRASES, slug

HERE = os.path.dirname(os.path.abspath(__file__))
RATE, FRAME = 16000, 480                        # 30 ms


def mic():
    for cmd in (["parecord", "--raw", "--format=s16le", "--rate=16000", "--channels=1"],
                ["pw-record", "--rate", "16000", "--channels", "1", "--format", "s16", "-"],
                ["arecord", "-q", "-f", "S16_LE", "-r", "16000", "-c", "1", "-t", "raw"]):
        try: return subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except FileNotFoundError: continue
    sys.exit("needs parecord, pw-record or arecord")


def rms(b):
    a = array.array("h", b); return math.sqrt(sum(x * x for x in a) / max(1, len(a)))


class Takes:
    """Cuts the microphone stream into utterances by loudness."""
    def __init__(self, stream): self.s, self.floor = stream, None

    def frame(self):
        b = self.s.read(FRAME * 2)
        if len(b) < FRAME * 2: raise EOFError
        return b

    def calibrate(self):
        lv = sorted(rms(self.frame()) for _ in range(40))
        self.floor = max(60.0, lv[len(lv) // 2])

    def drain(self):                            # forget what came in while we waited for a key
        os.set_blocking(self.s.fileno(), False)
        try:
            while self.s.read(65536): pass
        except (BlockingIOError, TypeError): pass
        os.set_blocking(self.s.fileno(), True)

    def next(self, give_up_s=10):
        lead, waited = collections.deque(maxlen=12), 0          # 0.36 s before the start
        while True:
            f = self.frame(); lead.append(f); lv = rms(f)
            if lv > self.floor * 3.5: break
            self.floor = 0.97 * self.floor + 0.03 * max(60.0, lv); waited += 1
            if waited * 0.03 > give_up_s: return None
        frames, quiet = list(lead), 0
        while len(frames) < 200 and quiet < 27:                 # max 6 s; ends after 0.8 s of quiet
            f = self.frame(); frames.append(f)
            quiet = quiet + 1 if rms(f) < self.floor * 2.0 else 0
        return b"".join(frames[:len(frames) - 20])              # keep ~0.2 s after the last sound


class Board:
    """The board's serial log, and "dump on" to make it send each window it classifies."""
    def __init__(self, port):
        import select; self.select = select
        subprocess.run(["stty", "-F", port, "115200", "raw", "-echo", "-hupcl"], check=False)
        self.fd = os.open(port, os.O_RDWR | os.O_NONBLOCK); self.buf = b""

    def lines(self, seconds):
        end = time.time() + seconds
        while time.time() < end:
            r, _, _ = self.select.select([self.fd], [], [], 0.05)
            if r:
                try: self.buf += os.read(self.fd, 65536)
                except (BlockingIOError, OSError): pass
            while b"\n" in self.buf:
                l, self.buf = self.buf.split(b"\n", 1); yield l.decode(errors="replace").strip()

    def send(self, text): os.write(self.fd, (text + "\n").encode())

    def close(self):
        try: os.close(self.fd)
        except OSError: pass

    def take(self, seconds=9):
        """→ (window bytes, what it heard, p) or None"""
        dump, win = None, None
        for l in self.lines(seconds):
            if l.startswith("[dump] begin"):
                _, _, n, start = l.split(); dump, start = [], int(start); continue
            if l == "[dump] end" and dump is not None:
                try: pcm = base64.b64decode("".join(dump))
                except Exception: pcm = b""
                win = pcm[start * 2: start * 2 + 2 * 55840] if len(pcm) >= start * 2 + 2 * 55840 else None
                dump = None; continue
            if dump is not None and l.startswith("[dump] "): dump.append(l[7:]); continue
            m = re.search(r'heard "([^"]+)" \(p=([\d.]+)', l) or re.search(r'best guess "([^"]+)" p=([\d.]+)', l)
            if m: return win, m[1], float(m[2])
            if "short noise" in l: return None, "(a short noise)", 0.0
        return None


def record_board(a, spk, plan):
    """→ [(phrase, what the board heard, p)] for every take kept"""
    b = Board(a.port)
    print("Waiting for the board...")
    for l in b.lines(4): pass
    b.send("dump on")
    if not any("dumping windows: on" in l for l in b.lines(3)):
        for l in b.lines(25):                               # opening the port may have restarted it
            if l.startswith("Ready."): break
        b.send("dump on")
        if not any("dumping windows: on" in l for l in b.lines(3)):
            sys.exit("the board didn't answer \"dump on\": is it running the home-node-s3-tflite firmware, and the monitor closed?")
    done, k, kept = 0, 0, []
    try:
        while k < len(plan):
            p = plan[k]
            print(f'\n[{k + 1}/{len(plan)}]  Say "Hey Nova", wait for the beep, then:   "{p}"')
            woke = any("listening for a command" in l for l in b.lines(12))
            if not woke: print("   (it didn't hear \"Hey Nova\": try again)"); continue
            print("   ...listening")
            t = b.take()
            if t is None or t[0] is None:
                print(f"   (nothing captured{': ' + t[1] if t else ''}; again)"); continue
            win, heard, pr = t
            mark = "✓" if heard == p and pr >= 0.7 else "✗"
            print(f"   {mark} the board heard \"{heard}\" ({pr:.0%})   Enter = keep, r = redo, q = stop: ", end="", flush=True)
            key = sys.stdin.readline().strip().lower()
            for l in b.lines(0.2): pass
            if key == "r": continue
            d = os.path.join(HERE, "data", "real", spk + "-board", slug(p)); os.makedirs(d, exist_ok=True)
            f = os.path.join(d, f"{len(glob.glob(os.path.join(d, '*.wav'))):02d}.wav")
            with wave.open(f, "wb") as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(RATE); w.writeframes(win)
            done += 1; k += 1; kept.append((p, heard, pr))
            if key == "q": break
    except KeyboardInterrupt:
        print("\n(stopped)")
    finally:
        b.send("dump off"); b.close()
    print(f"\n{done} takes saved in data/real/{spk}-board/. Then: python prepare.py && python train.py")
    return kept


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--speaker", required=True, help="a short name, e.g. keith (folder name)")
    ap.add_argument("--takes", type=int, default=5)
    ap.add_argument("--only", help="comma-separated words: only phrases containing one of them")
    ap.add_argument("--board", action="store_true", help="record through the board's microphone (serial port)")
    ap.add_argument("--port", default="/dev/ttyACM0")
    a = ap.parse_args()
    spk = re.sub(r"[^a-z0-9_-]+", "_", a.speaker.lower())
    words = [w.strip().lower() for w in a.only.split(",")] if a.only else None
    phrases = [p for p in PHRASES if not words or any(w in p for w in words)]
    if not phrases: sys.exit("no phrase matches --only")
    plan = [p for p in phrases for _ in range(a.takes)]
    random.shuffle(plan)
    if a.board: return record_board(a, spk, plan)
    print(f"{len(plan)} takes: {len(phrases)} phrases x {a.takes}. Saved to data/real/{spk}/.\n"
          "Quiet for a second while it measures the room...")
    proc = mic(); t = Takes(proc.stdout)
    done = 0
    try:
        t.calibrate()
        k = 0
        while k < len(plan):
            p = plan[k]
            d = os.path.join(HERE, "data", "real", spk, slug(p))
            os.makedirs(d, exist_ok=True)
            n = len(glob.glob(os.path.join(d, "*.wav")))
            print(f'\n[{k + 1}/{len(plan)}]  Say:  "{p}"')
            t.drain()
            audio = t.next()
            if audio is None: print("   (heard nothing: say it a bit louder)"); continue
            sec = len(audio) / 2 / RATE
            peak = max(abs(x) for x in array.array("h", audio)) / 32768
            note = "  (too short, was it cut?)" if sec < 0.7 else "  (very loud: clipped, step back)" if peak > 0.98 else \
                   "  (very quiet: come closer)" if peak < 0.05 else ""
            print(f"   got {sec:.1f} s, peak {peak:.0%}{note}   Enter = keep, r = redo, q = stop: ", end="", flush=True)
            key = sys.stdin.readline().strip().lower()
            if key == "r": continue
            f = os.path.join(d, f"{n:02d}.wav")
            with wave.open(f, "wb") as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(RATE); w.writeframes(audio)
            done += 1; k += 1
            if key == "q": break
    except (KeyboardInterrupt, EOFError):
        print("\n(stopped)")
    finally:
        proc.terminate()
    print(f"\n{done} takes saved in data/real/{spk}/. Then: python prepare.py && python train.py")


if __name__ == "__main__":
    main()
