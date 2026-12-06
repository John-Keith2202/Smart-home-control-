#!/usr/bin/env sh
# Copy the web app into the firmware's data/ folder, ready for "Upload LittleFS" in the Arduino IDE.
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/firmware/home-node/data"
rm -rf "$DEST"
mkdir -p "$DEST"
cp -R "$ROOT/app/." "$DEST/"
echo "Copied app → $DEST ($(find "$DEST" -type f | wc -l | tr -d ' ') files)"
