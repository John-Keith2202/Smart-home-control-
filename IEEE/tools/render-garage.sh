#!/usr/bin/env bash
# ES-Wagen Homes: render the inside of the garage (tools/cars/garage.py) into the app:
#   app/img/garage-wall.webp  the armoury wall (the owner's kit on a slat panel)
#   app/img/garage-car.webp   the Batmobile, with its shadow
# and write where they go into app/js/rooms.js (the GARAGE_ART line). The room view darkens them at night
# like the rest of the room, so there is one picture each.
#
#   tools/render-garage.sh            models from ~/Downloads (cars/bat_mobile.zip, Inventory/*.zip)
# Env: MODELS_DIR (~/Downloads), PPU (pixels per drawing unit, 110), SAMPLES (96)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CACHE="$ROOT/tools/cars/.cache"; mkdir -p "$CACHE"
HDRI="$CACHE/kloofendal_48d_partly_cloudy_puresky_1k.hdr"   # CC0, polyhaven.com
[ -s "$HDRI" ] || curl -sSfL -o "$HDRI" https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/kloofendal_48d_partly_cloudy_puresky_1k.hdr
blender -b --factory-startup -P "$ROOT/tools/cars/garage.py" -- --dir "${MODELS_DIR:-$HOME/Downloads}" --out "$CACHE" \
  --hdri "$HDRI" --ppu "${PPU:-110}" --samples "${SAMPLES:-96}" | grep -E "^wrote|Error|Traceback" || true
python3 - "$CACHE" "$ROOT/app" <<'EOF'
import sys, json, os, re
from PIL import Image
cache, app = sys.argv[1], sys.argv[2]
info = json.load(open(f'{cache}/garage-info.json'))
art = {}
for name, key in (('garage-wall', 'wall'), ('garage-car', 'car')):
    im = Image.open(f'{cache}/{name}.png').convert('RGBA')
    x, y, w, h = info[name]['rect']
    # crop to what's there; move the rectangle with it
    bb = im.getbbox() or (0, 0, im.width, im.height)
    sx, sy = w / im.width, h / im.height
    im = im.crop(bb)
    art[key] = [round(x + bb[0] * sx, 3), round(y + bb[1] * sy, 3), round((bb[2] - bb[0]) * sx, 3), round((bb[3] - bb[1]) * sy, 3)]
    im.save(f'{app}/img/{name}.webp', 'WEBP', quality=82, method=6)
    print(f'{name}.webp', os.path.getsize(f'{app}/img/{name}.webp') // 1024, 'KB', im.size, art[key])
p = f'{app}/js/rooms.js'; s = open(p).read()
line = f"  const GARAGE_ART = {json.dumps(art).replace(' ', '').replace(',', ', ')};   // written by tools/render-garage.sh"
s, n = re.subn(r'^  const GARAGE_ART = .*$', line, s, flags=re.M)
assert n == 1, 'rooms.js: GARAGE_ART line not found'
open(p, 'w').write(s)
EOF
