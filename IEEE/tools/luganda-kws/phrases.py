"""The commands the model learns: the unique phrases of ../luganda/phrases.txt, in file order, and what each does."""
import os, re
HERE = os.path.dirname(os.path.abspath(__file__))
SPECIAL_ONE = ('@good_night', '@good_morning', '@thanks')


def load(path=os.path.join(HERE, '..', 'luganda', 'phrases.txt')):
    rows = []                                        # (what, on, text)
    for line in open(path, encoding='utf-8'):
        line = line.split('#', 1)[0].strip()
        if not line: continue
        p = [x.strip() for x in line.split('|')]
        rows.append((p[0], True, re.sub(r'\s+', ' ', p[1].lower())))
        if p[0] not in SPECIAL_ONE: rows.append((p[0], False, re.sub(r'\s+', ' ', p[2].lower())))
    return rows


ROWS = load()
PHRASES = list(dict.fromkeys(t for _, _, t in ROWS))  # unique, in order
slug = lambda t: re.sub(r'[^a-z0-9]+', '_', t).strip('_')
