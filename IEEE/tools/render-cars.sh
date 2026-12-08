#!/usr/bin/env bash
# ES-Wagen Homes: render the two cars in the carport (tools/cars/render.py) into the app:
#   app/img/cars-day.webp and app/img/cars-night.webp (the night one is the day one in the drawing's night
#   colours: exterior.js NIGHT, c × 0.3 mixed 32 % with #121826, so the cars darken exactly like the house).
#
#   tools/render-cars.sh [left-model] [right-model]
# Models: .glb / .gltf / .fbx, or the .zip Sketchfab gives you. Without arguments it looks in ~/Downloads/cars
# for the BMW M4 Red Eyes (left bay) and the Toyota Fortuner Gen 3 (right bay). STANDIN=1: blocks stand in for missing ones.
# Env: PPU (pixels per drawing unit, 300), SAMPLES (96), SHADOW (shadow strength, 0.7),
#      FLIP_LEFT / FLIP_RIGHT=1 if a car comes out backwards.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DL="${CARS_DIR:-$HOME/Downloads/cars}"
pick() { find "$DL" -maxdepth 2 -iregex ".*$1.*\.\(glb\|gltf\|fbx\|zip\)" 2>/dev/null | head -1 || true; }
LEFT="${1:-$(pick 'bmw_m4_red_eyes')}"
RIGHT="${2:-$(pick 'toyota_fortuner_gen_3')}"
if [ -z "$LEFT$RIGHT" ] && [ "${STANDIN:-0}" != 1 ]; then
  echo "No car models found in $DL (or given). Download them from Sketchfab (see README, \"The cars\"),"
  echo "or run with STANDIN=1 to test the camera with blocks (that writes block pictures into the app)." >&2
  exit 1
fi
CACHE="$ROOT/tools/cars/.cache"; mkdir -p "$CACHE"
HDRI="$CACHE/kloofendal_48d_partly_cloudy_puresky_1k.hdr"   # CC0, polyhaven.com
[ -s "$HDRI" ] || curl -sSfL -o "$HDRI" https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/kloofendal_48d_partly_cloudy_puresky_1k.hdr
echo "left bay:  ${LEFT:-(stand-in block)}"
echo "right bay: ${RIGHT:-(stand-in block)}"
blender -b --factory-startup -P "$ROOT/tools/cars/render.py" -- \
  --left "${LEFT}" --right "${RIGHT}" --out "$CACHE" --hdri "$HDRI" \
  --ppu "${PPU:-300}" --samples "${SAMPLES:-96}" --flip-left "${FLIP_LEFT:-0}" --flip-right "${FLIP_RIGHT:-0}" | grep -E "wrote|Error|error" || true
python3 - "$CACHE/cars.png" "$ROOT/app/img" <<'EOF'
import sys
from PIL import Image
src, out = sys.argv[1], sys.argv[2]
day = Image.open(src).convert('RGBA')
# the shadow catcher's shadows are black see-through pixels: soften them a little (SHADOW, 0.7)
import os, numpy as np
px = np.array(day).astype(np.float32)
shadow = (px[..., :3].sum(-1) < 12) & (px[..., 3] < 250)
px[..., 3] = np.where(shadow, px[..., 3] * float(os.environ.get('SHADOW', '0.7')), px[..., 3])
day = Image.fromarray(px.round().astype(np.uint8), 'RGBA')
day.save(f'{out}/cars-day.webp', 'WEBP', quality=80, method=6)
r, g, b, a = day.split()
n = (0x12, 0x18, 0x26)
night = Image.merge('RGBA', [ch.point(lambda v, k=k: round(v * 0.3 * 0.68 + k * 0.32)) for ch, k in zip((r, g, b), n)] + [a])
night.save(f'{out}/cars-night.webp', 'WEBP', quality=80, method=6)
import os
print('cars-day.webp', os.path.getsize(f'{out}/cars-day.webp') // 1024, 'KB; cars-night.webp', os.path.getsize(f'{out}/cars-night.webp') // 1024, 'KB;', day.size)
EOF
