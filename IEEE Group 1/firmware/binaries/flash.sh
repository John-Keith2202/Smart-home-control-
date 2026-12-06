#!/usr/bin/env bash
# Flash the complete firmware (app + ESP-SR speech model) to the ESP32-S3-WROOM-1-N8R8.
# Usage:  ./flash.sh [port]        e.g.  ./flash.sh /dev/ttyACM0
# Needs esptool:  pip install esptool   (or use the one shipped with the Arduino ESP32 core)
# Disconnect the 220 V mains before plugging in USB.
set -e
PORT="${1:-/dev/ttyACM0}"
cd "$(dirname "$0")"
esptool --chip esp32s3 --port "$PORT" --baud 921600 write-flash 0x0 voice_light_full_8MB.bin
