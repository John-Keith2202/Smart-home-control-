// MAX7219 8x8 dot matrix: shows what the house is doing. Driven only from loop(), so it needs no locking.
//   idle       a little house; its windows are lit while any light is on
//   listening  sound bars, after "Hey Nova"
//   a change   scrolls e.g. "KITCHEN ON", whoever made it (voice, app, button, automation)
// Pins and orientation are in board.h (MATRIX_*). Several modules in a chain (a 4-in-1 board) work too.
#pragma once
#include <Arduino.h>
#include "board.h"

namespace matrix {

static const int W = MATRIX_MODULES * 8;
static uint8_t fb[W];               // one byte per column, bit 0 = top row
static uint8_t shown[W];
static bool dirty = true;

// ---------------------------------------------------------------- the chip
static void send(uint8_t reg, const uint8_t* perModule) {   // one register, every module in the chain
  digitalWrite(MATRIX_CS, LOW);
  for (int m = MATRIX_MODULES - 1; m >= 0; m--) {          // the last module in the chain is shifted first
    shiftOut(MATRIX_DIN, MATRIX_CLK, MSBFIRST, reg);
    shiftOut(MATRIX_DIN, MATRIX_CLK, MSBFIRST, perModule[m]);
  }
  digitalWrite(MATRIX_CS, HIGH);
}
static void sendAll(uint8_t reg, uint8_t v) {
  uint8_t d[MATRIX_MODULES];
  memset(d, v, sizeof d);
  send(reg, d);
}
static void brightness(uint8_t level) { sendAll(0x0A, level & 0x0F); }   // 0-15

// pixel (x, y) of the picture, for row r / column c of module m's LEDs, after MATRIX_ROTATE
static bool pixelFor(int m, int r, int c) {
  int x, y;
  switch (MATRIX_ROTATE & 3) {
    case 0: x = c; y = r; break;
    case 1: x = r; y = 7 - c; break;
    case 2: x = 7 - c; y = 7 - r; break;
    default: x = 7 - r; y = c; break;
  }
  if (MATRIX_FLIP) x = 7 - x;
  int mod = MATRIX_REVERSE_CHAIN ? MATRIX_MODULES - 1 - m : m;
  return fb[mod * 8 + x] >> y & 1;
}

static void flush() {
  if (!dirty && !memcmp(fb, shown, W)) return;
  dirty = false;
  memcpy(shown, fb, W);
  for (int r = 0; r < 8; r++) {
    uint8_t d[MATRIX_MODULES];
    for (int m = 0; m < MATRIX_MODULES; m++) {
      uint8_t b = 0;
      for (int c = 0; c < 8; c++) if (pixelFor(m, r, c)) b |= 0x80 >> c;
      d[m] = b;
    }
    send(r + 1, d);
  }
}

// ---------------------------------------------------------------- 5x7 font: space, 0-9, A-Z (column bytes, bit 0 = top)
static const uint8_t FONT[][5] = {
  {0x00,0x00,0x00,0x00,0x00},                                                         // ' '
  {0x3E,0x51,0x49,0x45,0x3E},{0x00,0x42,0x7F,0x40,0x00},{0x42,0x61,0x51,0x49,0x46},   // 0 1 2
  {0x21,0x41,0x45,0x4B,0x31},{0x18,0x14,0x12,0x7F,0x10},{0x27,0x45,0x45,0x45,0x39},   // 3 4 5
  {0x3C,0x4A,0x49,0x49,0x30},{0x01,0x71,0x09,0x05,0x03},{0x36,0x49,0x49,0x49,0x36},   // 6 7 8
  {0x06,0x49,0x49,0x29,0x1E},                                                         // 9
  {0x7E,0x11,0x11,0x11,0x7E},{0x7F,0x49,0x49,0x49,0x36},{0x3E,0x41,0x41,0x41,0x22},   // A B C
  {0x7F,0x41,0x41,0x22,0x1C},{0x7F,0x49,0x49,0x49,0x41},{0x7F,0x09,0x09,0x09,0x01},   // D E F
  {0x3E,0x41,0x49,0x49,0x7A},{0x7F,0x08,0x08,0x08,0x7F},{0x00,0x41,0x7F,0x41,0x00},   // G H I
  {0x20,0x40,0x41,0x3F,0x01},{0x7F,0x08,0x14,0x22,0x41},{0x7F,0x40,0x40,0x40,0x40},   // J K L
  {0x7F,0x02,0x0C,0x02,0x7F},{0x7F,0x04,0x08,0x10,0x7F},{0x3E,0x41,0x41,0x41,0x3E},   // M N O
  {0x7F,0x09,0x09,0x09,0x06},{0x3E,0x41,0x51,0x21,0x5E},{0x7F,0x09,0x19,0x29,0x46},   // P Q R
  {0x46,0x49,0x49,0x49,0x31},{0x01,0x01,0x7F,0x01,0x01},{0x3F,0x40,0x40,0x40,0x3F},   // S T U
  {0x1F,0x20,0x40,0x20,0x1F},{0x3F,0x40,0x38,0x40,0x3F},{0x63,0x14,0x08,0x14,0x63},   // V W X
  {0x07,0x08,0x70,0x08,0x07},{0x61,0x51,0x49,0x45,0x43},                              // Y Z
};
static const uint8_t* glyph(char ch) {
  if (ch >= 'a' && ch <= 'z') ch -= 32;
  if (ch >= '0' && ch <= '9') return FONT[1 + ch - '0'];
  if (ch >= 'A' && ch <= 'Z') return FONT[11 + ch - 'A'];
  return FONT[0];
}

// ---------------------------------------------------------------- faces (rows top to bottom, bit 7 = left)
static const uint8_t SMILE[8]   = {0x3C, 0x42, 0xA5, 0x81, 0xA5, 0x99, 0x42, 0x3C};   // 🙂
static const uint8_t BLINK[8]   = {0x3C, 0x42, 0x81, 0xE7, 0xA5, 0x99, 0x42, 0x3C};   // 🙂 eyes shut
static const uint8_t GRIN[8]    = {0x3C, 0x42, 0xA5, 0x81, 0xBD, 0x99, 0x42, 0x3C};   // 😁
static const uint8_t SLEEPY[8]  = {0x3C, 0x42, 0x81, 0xE7, 0x81, 0x99, 0x42, 0x3C};   // 😴
static const uint8_t WOW_BIG[8] = {0x3C, 0x42, 0xA5, 0x81, 0x99, 0xA5, 0x5A, 0x3C};   // 😮 listening
static const uint8_t WOW_SM[8]  = {0x3C, 0x42, 0xA5, 0x81, 0x81, 0x99, 0x42, 0x3C};
static const uint8_t NEUTRAL[8] = {0x3C, 0x42, 0xA5, 0x81, 0x81, 0xBD, 0x42, 0x3C};   // 😐
static const uint8_t SAD[8]     = {0x3C, 0x42, 0xA5, 0x81, 0x99, 0xA5, 0x42, 0x3C};   // 🙁
static const uint8_t WINK[8]    = {0x3C, 0x42, 0xA1, 0x87, 0xA5, 0x99, 0x42, 0x3C};   // 😉

// ---------------------------------------------------------------- what's on it
enum Mode : uint8_t { IDLE, LISTEN, FACE, SCROLL };
static Mode mode = IDLE;
static char text[48], pending[48];
static int textCols = 0, scrollX = 0;
static uint32_t lastStep = 0, lastScroll = 0, faceUntil = 0;
static const uint8_t* face = SMILE;
static bool listening = false, anyOn = false, speechOk = true, heardSinceWake = false;

static void drawRows(const uint8_t rows[8], int x0) {
  for (int x = 0; x < 8; x++) {
    uint8_t col = 0;
    for (int y = 0; y < 8; y++) if (rows[y] & (0x80 >> x)) col |= 1 << y;
    if (x0 + x >= 0 && x0 + x < W) fb[x0 + x] = col;
  }
}
static void drawFace(const uint8_t rows[8]) {   // centred; on a chain of modules, the face sits in the middle
  memset(fb, 0, W);
  drawRows(rows, (W - 8) / 2);
}

static int textColumn(int i) {          // column i of the text, 6 columns per letter (5 + a gap)
  int ch = i / 6, c = i % 6;
  if (ch < 0 || ch >= (int)strlen(text) || c == 5) return 0;
  return glyph(text[ch])[c];
}

static void backToRest() {
  mode = listening ? LISTEN : IDLE;
  brightness(listening ? MATRIX_BRIGHTNESS : MATRIX_IDLE_BRIGHTNESS);
}

static void scroll(const char* msg) {
  strlcpy(text, msg, sizeof text);
  textCols = strlen(text) * 6;
  scrollX = -W;                         // start just off the right edge
  mode = SCROLL;
  brightness(MATRIX_BRIGHTNESS);
}

// a face for `ms`, then the text (if any), then back to idle or listening
static void showFace(const uint8_t rows[8], uint32_t ms, const char* then = nullptr) {
  face = rows;
  faceUntil = millis() + ms;
  strlcpy(pending, then ? then : "", sizeof pending);
  mode = FACE;
  brightness(MATRIX_BRIGHTNESS);
}

// ---------------------------------------------------------------- called from the firmware
static void begin() {
  pinMode(MATRIX_DIN, OUTPUT);
  pinMode(MATRIX_CLK, OUTPUT);
  pinMode(MATRIX_CS, OUTPUT);
  digitalWrite(MATRIX_CS, HIGH);
  sendAll(0x0F, 0);      // display test off
  sendAll(0x09, 0);      // no BCD decoding: raw pixels
  sendAll(0x0B, 7);      // all 8 rows
  sendAll(0x0C, 1);      // wake up
  memset(fb, 0, W);
  dirty = true;
  flush();
  showFace(WINK, 1200, "HEY NOVA");   // the text also shows whether the module is the right way round
}

static void setListening(bool on) {
  bool was = listening;
  listening = on;
  if (on && !was) heardSinceWake = false;
  if (on && mode != SCROLL && mode != FACE) { mode = LISTEN; brightness(MATRIX_BRIGHTNESS); }
  if (!on && was && mode == LISTEN && !heardSinceWake) showFace(NEUTRAL, 1000);   // woke up, but no command came
}
static void setAnyOn(bool on) { anyOn = on; }
static void setSpeechOk(bool ok) { speechOk = ok; }

// 😁 then "KITCHEN ON": the output's spoken name without "light(s)", or its name
static void showChange(const char* say, const char* name, bool on) {
  char what[32];
  strlcpy(what, (say && *say) ? say : name, sizeof what);
  char* end = what + strlen(what);
  if (end - what > 7 && !strcasecmp(end - 7, " lights")) end[-7] = 0;
  else if (end - what > 6 && !strcasecmp(end - 6, " light")) end[-6] = 0;
  char msg[48];
  snprintf(msg, sizeof msg, "%s %s", what, on ? "ON" : "OFF");
  heardSinceWake = true;
  showFace(on ? GRIN : SMILE, 500, msg);
}

static void showText(const char* msg) { heardSinceWake = true; showFace(GRIN, 500, msg); }

static void loop() {
  uint32_t now = millis();
  if (now - lastStep < 30) return;
  lastStep = now;
  switch (mode) {
    case FACE:
      drawFace(face);
      if ((int32_t)(now - faceUntil) >= 0) {
        if (pending[0]) scroll(pending); else backToRest();
      }
      break;
    case SCROLL:
      if (now - lastScroll < 60) break;  // 60 ms a column
      lastScroll = now;
      scrollX++;
      for (int x = 0; x < W; x++) fb[x] = textColumn(scrollX + x);
      if (scrollX > textCols) backToRest();
      break;
    case LISTEN:
      if (!listening) { backToRest(); break; }
      drawFace((now / 300) % 2 ? WOW_BIG : WOW_SM);   // 😮, mouth moving
      break;
    case IDLE:
      if (!speechOk) drawFace(SAD);
      else if (!anyOn) drawFace(SLEEPY);
      else drawFace(now % 4000 < 150 ? BLINK : SMILE);   // blinks every 4 s
      break;
  }
  flush();
}

}  // namespace matrix
