// MAX7219 8x8 dot matrix: a face that shows what the house and the voice are doing. Driven only from loop().
//
//   status (idle)          the speech engine isn't running: sad, with a tear now and then
//                          no Wi-Fi (the board runs its own network): unsure
//                          a light is on: smiling, blinking every few seconds
//                          everything off: asleep, breathing slowly
// The faces are eyes and a mouth only, no outline.
//   Wi-Fi                  joining: the signal builds up; joined: the signal, a tick, a grin; couldn't join: the
//                          signal with a cross, then a tear
//   "Hey Nova"             an excited bounce, then all ears: an open mouth, and along the bottom row a bar that
//                          runs out until the command time is up (it starts again after each command, and blinks
//                          in the last 1.5 s); while someone is saying a command the bar stops, the lips close
//                          and a dot sweeps along the bottom until it has worked out what was said
//   a command / a change   no words: a picture of the room, then the appliance going on or off:
//                            rooms: sofa (living room), table (dining), pot (kitchen), car (garage), stairs (the
//                            stair lights), the nook under the stairs (its strip and reading lights), car (the
//                            security lamp over the cars), door (hall),
//                            bed with 1-3 dots (bedroom 1-3), bath, house (anywhere else)
//                            on: bright and moving: a bulb that shines, a fan that spins, a lamp that glows, a
//                            beating heart (the mood light), a plug that sparks, the steps lighting one after
//                            another from the bottom, an LED strip lighting along its length with its light falling
//                            onto the seat, a reading light pouring a cone of light down onto the seat;
//                            off: dim, and the light goes out the way it came (the steps from the top, the strip
//                            back along its length, the cone back up into the lamp), then still
//                            all the lights: the house, then a bulb
//   nothing heard          puzzled, with a "?"
//
// and for fun:
//   party mode             a party hat and "PARTY TIME", then it dances (bobbing from side to side with a grin,
//                          a cheer, a cheeky tongue), throws confetti and pulses a heart, round and round
//                          ("Hey Nova, start the party" / "stop the party", or hold BOOT for a second)
//   "good night"           a moon with a twinkling star, then asleep (and every light goes off)
//   "good morning"         a shining sun
//   "thank you"            a happy face and a heart, "ANYTIME"
//   lots at once           five changes within 3 s make it dizzy: X eyes, wobbling, "WHOA"
//   idle tricks            now and then it looks around, sticks its tongue out or winks; in the dark it yawns
//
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
static uint8_t bright = 0;
static void brightness(uint8_t v) { bright = v & 0x0F; sendAll(0x0A, bright); }   // 0-15
static void setup() {    // the chip's settings; sent again every second, so a glitch (a relay switching nearby) heals
  sendAll(0x0F, 0);      // display test off
  sendAll(0x09, 0);      // no BCD decoding: raw pixels
  sendAll(0x0B, 7);      // all 8 rows
  sendAll(0x0C, 1);      // wake up
  sendAll(0x0A, bright);
}

// pixel (x, y) of the picture, for row r / column c of module m's LEDs, after MATRIX_ROTATE (quarter turns clockwise)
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

// ---------------------------------------------------------------- 5x7 font: space, 0-9, A-Z, '.', '?' (column bytes, bit 0 = top)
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
  {0x00,0x60,0x60,0x00,0x00},{0x02,0x01,0x51,0x09,0x06},                              // . ?
  {0x23,0x13,0x08,0x64,0x62},{0x08,0x08,0x08,0x08,0x08},                              // % -
};
static const uint8_t* glyph(char ch) {
  if (ch >= 'a' && ch <= 'z') ch -= 32;
  if (ch >= '0' && ch <= '9') return FONT[1 + ch - '0'];
  if (ch >= 'A' && ch <= 'Z') return FONT[11 + ch - 'A'];
  if (ch == '.') return FONT[37];
  if (ch == '?') return FONT[38];
  if (ch == '%') return FONT[39];
  if (ch == '-') return FONT[40];
  return FONT[0];
}

// ---------------------------------------------------------------- faces (rows top to bottom, bit 7 = left)
// One character throughout: the eyes are always 2x2 on rows 1-2 (columns 1-2 and 5-6), shut eyes a line on row 2,
// wide eyes grow up into row 0, and the mouth sits on rows 4-6 (row 7: a big open mouth, or the listening bar).
typedef uint8_t Face[8];
static const Face SMILE     = {0b00000000, 0b01100110, 0b01100110, 0b00000000, 0b10000001, 0b01000010, 0b00111100, 0b00000000};   // a smile
static const Face BLINK     = {0b00000000, 0b00000000, 0b01100110, 0b00000000, 0b10000001, 0b01000010, 0b00111100, 0b00000000};   // blinking
static const Face GRIN      = {0b00000000, 0b01100110, 0b01100110, 0b00000000, 0b11111111, 0b01111110, 0b00111100, 0b00000000};   // a big grin: a light on
static const Face CONTENT   = {0b00000000, 0b01000010, 0b10100101, 0b00000000, 0b10000001, 0b01000010, 0b00111100, 0b00000000};   // eyes shut happily (^ ^)
static const Face EXCITED   = {0b01100110, 0b01100110, 0b01100110, 0b00000000, 0b01111110, 0b01000010, 0b00111100, 0b00000000};   // wide eyes, mouth wide open
static const Face COOL      = {0b00000000, 0b11111111, 0b11100111, 0b01100110, 0b00000000, 0b00000010, 0b00111100, 0b00000000};   // sunglasses and a smirk
static const Face NEUTRAL   = {0b00000000, 0b01100110, 0b01100110, 0b00000000, 0b00000000, 0b01111110, 0b00000000, 0b00000000};   // a straight face
static const Face SLEEPY    = {0b00000000, 0b00000000, 0b01100110, 0b00000000, 0b00000000, 0b00011000, 0b00000000, 0b00000000};   // asleep
static const Face SNORE     = {0b00000000, 0b00000000, 0b01100110, 0b00000000, 0b00011000, 0b00100100, 0b00011000, 0b00000000};   // asleep, breathing out
static const Face SAD       = {0b00000000, 0b01100110, 0b01100110, 0b00000000, 0b00000000, 0b00111100, 0b01000010, 0b10000001};   // a frown
static const Face SAD_TEAR  = {0b00000000, 0b01100110, 0b01100110, 0b01000000, 0b01000000, 0b00111100, 0b01000010, 0b10000001};   // a frown and a tear
static const Face UNSURE    = {0b00000000, 0b01100110, 0b01100110, 0b00000000, 0b00000000, 0b00000110, 0b00111000, 0b01000000};   // a crooked mouth
static const Face PUZZLED   = {0b00000110, 0b01100110, 0b01100000, 0b00000000, 0b00000000, 0b00110010, 0b01001100, 0b00000000};   // one eye up, a squiggly mouth
static const Face WINK      = {0b00000000, 0b01100000, 0b01100110, 0b00000000, 0b10000001, 0b01000010, 0b00111100, 0b00000000};   // a wink
static const Face WOW_BIG   = {0b00000000, 0b01100110, 0b01100110, 0b00000000, 0b00111100, 0b01000010, 0b00111100, 0b00000000};   // listening: mouth open
static const Face WOW_SM    = {0b00000000, 0b01100110, 0b01100110, 0b00000000, 0b00011000, 0b00100100, 0b00011000, 0b00000000};   // listening: mouth smaller
static const Face WIDE      = {0b01100110, 0b01100110, 0b01100110, 0b00000000, 0b00011000, 0b00100100, 0b00011000, 0b00000000};   // listening, time nearly up
static const Face HEAR      = {0b00000000, 0b01100110, 0b01100110, 0b00000000, 0b00000000, 0b00111100, 0b00000000, 0b00000000};   // hearing a command: lips closed
static const Face HEART    = {0b01100110,   // the mood light on: a heart that beats
                              0b11111111,
                              0b11111111,
                              0b11111111,
                              0b01111110,
                              0b00111100,
                              0b00011000,
                              0b00000000};
static const Face HEART_SM = {0b00000000, 0b00100100, 0b01111110, 0b01111110, 0b00111100, 0b00011000, 0b00000000, 0b00000000};
static const Face PARTY_HAT = {0b00011000, 0b00111100, 0b01111110, 0b01000010, 0b00000000, 0b11111111, 0b01111110, 0b00111100};   // a party hat on a grin
static const Face TONGUE    = {0b00000000, 0b01100000, 0b01100110, 0b00000000, 0b01111110, 0b00001100, 0b00001100, 0b00000000};   // a wink, the tongue out
static const Face DIZZY     = {0b00000000, 0b10100101, 0b01000010, 0b10100101, 0b00000000, 0b00011000, 0b00100100, 0b00011000};   // X eyes and an o
static const Face YAWN      = {0b00000000, 0b00000000, 0b01100110, 0b00000000, 0b00111100, 0b01000010, 0b01000010, 0b00111100};   // eyes shut, mouth wide open
static const Face LOOK_L    = {0b00000000, 0b11001100, 0b11001100, 0b00000000, 0b10000001, 0b01000010, 0b00111100, 0b00000000};   // looking left
static const Face LOOK_R    = {0b00000000, 0b00110011, 0b00110011, 0b00000000, 0b10000001, 0b01000010, 0b00111100, 0b00000000};   // looking right
static const Face SUN_A    = {0b00011000,   // the sun, its rays twinkling between the two
                              0b00000000,
                              0b00111100,
                              0b10111101,
                              0b10111101,
                              0b00111100,
                              0b00000000,
                              0b00011000};
static const Face SUN_B    = {0b10000001, 0b01000010, 0b00111100, 0b00111100, 0b00111100, 0b00111100, 0b01000010, 0b10000001};
static const Face MOON_A   = {0b00111000,   // a crescent moon and a star
                              0b01100000,
                              0b11000000,
                              0b11000010,
                              0b11000000,
                              0b01100000,
                              0b00111000,
                              0b00000000};
static const Face MOON_B   = {0b00111000, 0b01100100, 0b11000000, 0b11000000, 0b11000000, 0b01100000, 0b00111000, 0b00000000};


// what changed, for the face it gets
// ---- icons: where a change happened (the room), then what changed, on (bright, moving) or off (dim, still)
static const Face ICON_SOFA = {0b00000000, 0b01111110, 0b01000010, 0b11000011, 0b11111111, 0b11111111, 0b01000010, 0b00000000};
static const Face ICON_TABLE = {0b00000000, 0b00011000, 0b00011000, 0b11111111, 0b11111111, 0b01000010, 0b01000010, 0b01000010};
static const Face ICON_POT = {0b01001000, 0b00100100, 0b00000000, 0b10111101, 0b11111111, 0b01111110, 0b01111110, 0b00111100};
static const Face ICON_CAR = {0b00000000, 0b00000000, 0b00111100, 0b01000100, 0b11111111, 0b11111111, 0b01100110, 0b00000000};
static const Face ICON_STAIRS = {0b00000011, 0b00000011, 0b00001111, 0b00001111, 0b00111111, 0b00111111, 0b11111111, 0b11111111};
static const Face ICON_BED = {0b00000000, 0b00000000, 0b10000000, 0b10110000, 0b11111111, 0b11111111, 0b10000001, 0b10000001};
static const Face ICON_BATH = {0b01100000, 0b10000000, 0b10000000, 0b11111111, 0b11111111, 0b01111110, 0b00111100, 0b01000010};
// the reading nook under the stairs: the steps going up, the alcove under them, a cushion on the seat
static const Face ICON_NOOK = {0b00000011,   //       ##
                               0b00001111,   //     ####
                               0b00001001,   //     #  #
                               0b00111001,   //   ###  #
                               0b00100001,   //   #    #
                               0b11101101,   // ### ## #
                               0b10111101,   // # #### #
                               0b11111111};  // ########
static const Face ICON_DOOR = {0b01111110, 0b01000010, 0b01000010, 0b01000110, 0b01000010, 0b01000010, 0b01000010, 0b01111110};
static const Face ICON_HOUSE = {0b00011000, 0b00111100, 0b01111110, 0b11111111, 0b01000010, 0b01011010, 0b01011010, 0b01111110};
static const Face ICON_BULB_OFF = {0b00111100, 0b01000010, 0b01000010, 0b01000010, 0b00100100, 0b00011000, 0b00111100, 0b00011000};
static const Face ICON_BULB_ON = {0b00111100, 0b01111110, 0b01111110, 0b01111110, 0b00111100, 0b00011000, 0b00111100, 0b00011000};
static const Face ICON_BULB_RAYS = {0b10111101, 0b01111110, 0b11111111, 0b01111110, 0b10111101, 0b00011000, 0b00111100, 0b00011000};
static const Face ICON_LAMP_OFF = {0b00111100, 0b01000010, 0b11111111, 0b00011000, 0b00011000, 0b00011000, 0b00111100, 0b01111110};
static const Face ICON_LAMP_ON = {0b00111100, 0b01111110, 0b11111111, 0b10011001, 0b01011010, 0b00011000, 0b00111100, 0b01111110};
static const Face ICON_LAMP_ON2 = {0b00111100, 0b01111110, 0b11111111, 0b01011010, 0b10011001, 0b00011000, 0b00111100, 0b01111110};
static const Face ICON_FAN_A = {0b00011000, 0b00011000, 0b00011000, 0b11111111, 0b11111111, 0b00011000, 0b00011000, 0b00011000};
static const Face ICON_FAN_B = {0b11000011, 0b11100111, 0b01111110, 0b00111100, 0b00111100, 0b01111110, 0b11100111, 0b11000011};
static const Face ICON_PLUG = {0b00100100, 0b00100100, 0b01111110, 0b01111110, 0b01111110, 0b00111100, 0b00011000, 0b00011000};
static const Face ICON_PLUG_ON = {0b00100100, 0b00100100, 0b01111110, 0b01011010, 0b01111110, 0b00111100, 0b00011000, 0b10011001};

// ---- Wi-Fi, a tick, a cross, a thermometer, a snowflake
static const Face ICON_WIFI = {0b01111110, 0b10000001, 0b00111100, 0b01000010, 0b00011000, 0b00100100, 0b00000000, 0b00011000};
static const Face ICON_X = {0b10000001, 0b01000010, 0b00100100, 0b00011000, 0b00011000, 0b00100100, 0b01000010, 0b10000001};
static const Face ICON_TICK = {0b00000000, 0b00000001, 0b00000011, 0b10000110, 0b11001100, 0b01111000, 0b00110000, 0b00000000};
static const Face ICON_THERMO = {0b00011000, 0b00100100, 0b00100100, 0b00100100, 0b00100100, 0b01011010, 0b01011010, 0b00111100};
static const Face ICON_SNOW = {0b10010010, 0b01010100, 0b00111000, 0b11111110, 0b00111000, 0b01010100, 0b10010010, 0b00000000};

enum Look : uint8_t { LOOK_LIGHT, LOOK_FAN, LOOK_MOOD, LOOK_OTHER, LOOK_LAMP, LOOK_STEPS, LOOK_STRIP, LOOK_SPOT };
// pictures drawn frame by frame instead of from one or two faces (the second picture of a change)
enum Anim : uint8_t { ANIM_NONE, ANIM_STEPS, ANIM_STRIP, ANIM_SPOT };
enum Wifi : uint8_t { WIFI_JOINING, WIFI_OK, WIFI_OWN };


// ---------------------------------------------------------------- narration, to check the animations without seeing them
#ifndef MATRIX_LOG
#define MATRIX_LOG true                  // every picture, scroll and resting state on the serial monitor ("[matrix] ...")
#endif
struct Named { const uint8_t* p; const char* name; };
static const Named NAMES[] = {
  {SMILE, "SMILE"},
  {BLINK, "BLINK"},
  {GRIN, "GRIN"},
  {CONTENT, "CONTENT"},
  {EXCITED, "EXCITED"},
  {COOL, "COOL"},
  {NEUTRAL, "NEUTRAL"},
  {SLEEPY, "SLEEPY"},
  {SNORE, "SNORE"},
  {SAD, "SAD"},
  {SAD_TEAR, "SAD_TEAR"},
  {UNSURE, "UNSURE"},
  {PUZZLED, "PUZZLED"},
  {WINK, "WINK"},
  {WOW_BIG, "WOW_BIG"},
  {WOW_SM, "WOW_SM"},
  {WIDE, "WIDE"},
  {HEAR, "HEAR"},
  {HEART, "HEART"},
  {HEART_SM, "HEART_SM"},
  {PARTY_HAT, "PARTY_HAT"},
  {TONGUE, "TONGUE"},
  {DIZZY, "DIZZY"},
  {YAWN, "YAWN"},
  {LOOK_L, "LOOK_L"},
  {LOOK_R, "LOOK_R"},
  {SUN_A, "SUN_A"},
  {SUN_B, "SUN_B"},
  {MOON_A, "MOON_A"},
  {MOON_B, "MOON_B"},
  {ICON_SOFA, "ICON_SOFA"},
  {ICON_TABLE, "ICON_TABLE"},
  {ICON_POT, "ICON_POT"},
  {ICON_CAR, "ICON_CAR"},
  {ICON_STAIRS, "ICON_STAIRS"},
  {ICON_BED, "ICON_BED"},
  {ICON_BATH, "ICON_BATH"},
  {ICON_NOOK, "ICON_NOOK"},
  {ICON_DOOR, "ICON_DOOR"},
  {ICON_HOUSE, "ICON_HOUSE"},
  {ICON_BULB_OFF, "ICON_BULB_OFF"},
  {ICON_BULB_ON, "ICON_BULB_ON"},
  {ICON_BULB_RAYS, "ICON_BULB_RAYS"},
  {ICON_LAMP_OFF, "ICON_LAMP_OFF"},
  {ICON_LAMP_ON, "ICON_LAMP_ON"},
  {ICON_LAMP_ON2, "ICON_LAMP_ON2"},
  {ICON_FAN_A, "ICON_FAN_A"},
  {ICON_FAN_B, "ICON_FAN_B"},
  {ICON_PLUG, "ICON_PLUG"},
  {ICON_PLUG_ON, "ICON_PLUG_ON"},
  {ICON_WIFI, "ICON_WIFI"},
  {ICON_X, "ICON_X"},
  {ICON_TICK, "ICON_TICK"},
  {ICON_THERMO, "ICON_THERMO"},
  {ICON_SNOW, "ICON_SNOW"}
};
static const char* nameOf(const uint8_t* p) {
  if (!p) return "-";
  for (const Named& n : NAMES) if (n.p == p) return n.name;
  return "(a drawn picture)";
}
#define MLOG(...) do { if (MATRIX_LOG) Serial.printf("[matrix] " __VA_ARGS__); } while (0)

// ---------------------------------------------------------------- what's on it
enum Mode : uint8_t { IDLE, LISTEN, FACE, SCROLL, PARTY, GAUGE };
static Mode mode = IDLE;
static char text[48], pending[48];
static int textCols = 0, scrollX = 0;
static uint32_t lastStep = 0, lastScroll = 0, faceUntil = 0;
static uint32_t faceFrom = 0;            // when the face came up: its frames and its bobbing start from here
static const uint8_t* face = SMILE;
static const uint8_t* face2 = nullptr;   // a second frame: the face alternates (a beating heart)
static uint16_t faceAltMs = 220;
static bool faceDim = false;             // shown dimmer (an appliance that went off)
static const uint8_t *nextFace = nullptr, *nextFace2 = nullptr;   // a second picture straight after this one
static uint32_t nextMs = 0;
static uint16_t nextAltMs = 220;
static bool nextDim = false;
static uint8_t anim = ANIM_NONE, nextAnim = ANIM_NONE;   // drawn frame by frame (drawAnim), on or off
static bool animOn = true, nextAnimOn = true;
static bool wobble = false;              // the face bobs from side to side
static uint8_t wobbleAmp = 1;            // how far (2: shaking its head)
static uint16_t wobbleMs = 150;
static const uint8_t* firstAlt = nullptr;
static int8_t wifiNews = -1;             // Wi-Fi news that waits for the command time to end
// a gauge: the thermometer filling up, or the light-level bars growing, then a face and the number
enum Gauge : uint8_t { G_TEMP, G_LIGHT };
static uint8_t gauge = G_TEMP;
static float gaugeLevel = 0;             // 0-1
static uint32_t gaugeFrom = 0;
static const uint8_t *gaugeFace = nullptr, *gaugeFace2 = nullptr;
static bool gaugeShiver = false;
static char gaugeText[24];
static bool party = false;
static uint32_t partyFrom = 0, nextTrick = 20000;
static uint32_t changeTimes[4] = {0};    // the four changes before this one, to get dizzy
static uint8_t changeIdx = 0;
static bool listening = false, anyOn = false, speechOk = true, heardSinceWake = false;
static uint8_t wifi = WIFI_JOINING;
static uint32_t listenEnd = 0, listenMs = 6000;   // when the command time runs out, and how long it was
static bool hearing = false;            // someone is saying a command: the time stops, it listens hard
static uint32_t restFrom = 0;           // when it came back to rest: blinks and snores count from here
static const uint8_t* laterFace = nullptr;   // shown, with its text, once it stops listening (or a scroll ends)
static char later[48] = "";

static void drawRows(const uint8_t rows[8], int x0) {
  for (int x = 0; x < 8; x++) {
    uint8_t col = 0;
    for (int y = 0; y < 8; y++) if (rows[y] & (0x80 >> x)) col |= 1 << y;
    if (x0 + x >= 0 && x0 + x < W) fb[x0 + x] = col;
  }
}
static void drawFace(const uint8_t rows[8], int dx = 0) {   // centred (dx: moved sideways); on a chain, in the middle
  memset(fb, 0, W);
  drawRows(rows, (W - 8) / 2 + dx);
}

static int textColumn(int i) {          // column i of the text, 6 columns per letter (5 + a gap)
  if (i < 0) return 0;                  // before the text (C++ division rounds towards 0: -1 / 6 is letter 0)
  int ch = i / 6, c = i % 6;
  if (ch < 0 || ch >= (int)strlen(text) || c == 5) return 0;
  return glyph(text[ch])[c];
}

static void scroll(const char* msg) {
  MLOG("scroll \"%s\"\n", msg);
  strlcpy(text, msg, sizeof text);
  textCols = strlen(text) * 6;
  scrollX = -W;                         // start just off the right edge
  mode = SCROLL;
  brightness(MATRIX_BRIGHTNESS);
}

// a face for `ms` (alternating with `alt` every altMs, if given; bobbing if `bob`), then the text (if any), then
// back to idle, listening or the party
static void showFace(const uint8_t rows[8], uint32_t ms, const char* then = nullptr, const uint8_t* alt = nullptr,
                     uint16_t altMs = 220, bool bob = false) {
  MLOG("face %s%s%s for %u ms%s%s%s\n", nameOf(rows), alt ? " / " : "", alt ? nameOf(alt) : "", (unsigned)ms,
       bob ? ", bobbing" : "", then && then[0] ? ", then scroll: " : "", then && then[0] ? then : "");
  face = rows;
  face2 = alt;
  faceAltMs = altMs;
  wobble = bob;
  faceFrom = millis();
  faceUntil = faceFrom + ms;
  strlcpy(pending, then ? then : "", sizeof pending);
  nextFace = nullptr;
  nextAnim = anim = ANIM_NONE;
  faceDim = false;
  wobbleAmp = 1; wobbleMs = 150;
  mode = FACE;
  brightness(MATRIX_BRIGHTNESS);
}

// two pictures in a row: the room, then the appliance (dim and still when it went off)
static void showPair(const uint8_t* first, uint32_t firstMs, const uint8_t* second, const uint8_t* second2,
                     uint32_t secondMs, uint16_t altMs, bool dim) {
  showFace(first, firstMs, nullptr, firstAlt, 250);
  firstAlt = nullptr;
  nextFace = second; nextFace2 = second2; nextMs = secondMs; nextAltMs = altMs; nextDim = dim;
  MLOG("  ...then %s%s%s for %u ms%s\n", nameOf(second), second2 ? " / " : "", second2 ? nameOf(second2) : "", (unsigned)secondMs, dim ? ", dim" : "");
}

// the room, then an appliance drawn frame by frame (on: lighting up; off: going out, then dim and still)
static void showPairAnim(const uint8_t* first, uint32_t firstMs, uint8_t a, bool on, uint32_t secondMs) {
  showFace(first, firstMs);
  nextAnim = a; nextAnimOn = on; nextMs = secondMs; nextDim = !on;
}

// joined: the Wi-Fi signal, then a tick and a grin. Couldn't join: the signal and a cross, then a tear.
static void showWifi(uint8_t state) {
  if (state == WIFI_OK) showPair(ICON_WIFI, 900, ICON_TICK, GRIN, 1600, 500, false);
  else { firstAlt = ICON_X; showPair(ICON_WIFI, 1600, SAD_TEAR, SAD, 1600, 400, false); }
}

static void backToRest() {
  if (!listening && wifiNews >= 0) {     // Wi-Fi news that waited for the command time
    uint8_t st = wifiNews;
    wifiNews = -1;
    showWifi(st);
    return;
  }
  if (!listening && later[0]) {         // the last change heard while listening, or a message that had to wait
    char msg[sizeof later];
    strlcpy(msg, later, sizeof msg);
    later[0] = 0;
    showFace(laterFace ? laterFace : SMILE, 400, msg);
    return;
  }
  mode = listening ? LISTEN : party ? PARTY : IDLE;
  restFrom = millis();
  MLOG("rest: %s\n", mode == LISTEN ? "listening timer" : mode == PARTY ? "party" : wifi == WIFI_JOINING ? "Wi-Fi connecting animation"
       : !speechOk ? "sad (no speech engine)" : wifi == WIFI_OWN ? "unsure (own network)" : anyOn ? "smile, blinking" : "sleepy/snoring");
  if (mode == PARTY) partyFrom = millis();   // the dance starts from the top, after "PARTY TIME" (or a change)
  brightness(mode == IDLE ? MATRIX_IDLE_BRIGHTNESS : MATRIX_BRIGHTNESS);
}

// a face and a text; while it listens the text waits its turn (the face only, then back to the timer)
static void tell(const uint8_t* f, const char* msg, const uint8_t* alt = nullptr, uint32_t ms = 0, uint16_t altMs = 220,
                 bool bob = false) {
  if (!ms) ms = alt || bob ? 900 : 500;
  if (listening) {
    strlcpy(later, msg, sizeof later);
    laterFace = f;
    showFace(f, ms < 800 ? 800 : ms, nullptr, alt, altMs, bob);
  } else {
    showFace(f, ms, msg, alt, altMs, bob);
  }
}

// the party: dance (bob with a grin, a cheer, a cheeky tongue), confetti, a beating heart; 9 s round
static void drawParty(uint32_t now) {
  uint32_t t = (now - partyFrom) % 9000;
  if (t < 4800) {
    uint32_t beat = t / 300;
    static const uint8_t* const MOVES[] = {GRIN, EXCITED, TONGUE, GRIN};
    drawFace(MOVES[(beat / 2) % 4], beat % 2 ? -1 : 1);
  } else if (t < 6600) {
    static uint32_t lastConfetti = 0;
    if (now - lastConfetti >= 110) {
      lastConfetti = now;
      memset(fb, 0, W);
      for (int k = 0; k < 3 * W / 2; k++) fb[random(0, W)] |= 1 << random(0, 8);
    }
  } else {
    drawFace((now / 250) % 2 ? HEART : HEART_SM);
  }
}

// the listening face, with the command time as a bar along the bottom row that runs out from the right
static void drawListening(uint32_t now) {
  Face rows;
  if (hearing) {                                            // someone is talking: lips closed, a dot sweeps the bottom
    memcpy(rows, HEAR, 8);
    int k = (now / 90) % 14, x = k < 8 ? k : 14 - k;        // back and forth: 0..7..1
    rows[7] = 0x80 >> x;
    drawFace(rows);
    return;
  }
  int32_t l = (int32_t)(listenEnd - now);
  uint32_t left = l <= 0 ? 0 : (uint32_t)l > listenMs ? listenMs : (uint32_t)l;
  const uint8_t* f = left < 1500 ? WIDE : (now / 250) % 2 ? WOW_BIG : WOW_SM;   // eyes widen near the end
  memcpy(rows, f, 8);
  int keep = (left * 8 + listenMs - 1) / listenMs;          // bar pixels still lit
  bool blinkOff = left < 1500 && (now / 150) % 2;
  rows[7] = blinkOff ? 0 : (uint8_t)(0xFF << (8 - keep));
  drawFace(rows);
}

// ---------------------------------------------------------------- appliances drawn frame by frame (t: ms since it came up)
static inline void px(Face f, int x, int y) { if (x >= 0 && x < 8 && y >= 0 && y < 8) f[y] |= 0x80 >> x; }
static inline int clampInt(int32_t v, int lo, int hi) { return v < lo ? lo : v > hi ? hi : v; }

// the step lights: four steps of two columns (step i's tread on row 6 - 2i). On, the steps light one after another
// from the bottom, as in the app, then a glint runs up the treads now and then. Off, they go out from the top.
static void drawSteps(Face f, bool on, uint32_t t) {
  int lit;
  if (on) lit = t < 120 ? 0 : clampInt((t - 120) / 150 + 1, 0, 4);
  else lit = t < 100 ? 4 : clampInt(4 - (int32_t)((t - 100) / 120 + 1), 0, 4);
  for (int i = 0; i < 4; i++) {
    int top = 6 - 2 * i;
    for (int x = 2 * i; x < 2 * i + 2; x++) {
      if (i < lit) for (int y = top; y < 8; y++) px(f, x, y);   // lit: the whole step glows
      else px(f, x, top);                                         // dark: only its nosing
    }
  }
  if (on && lit == 4 && t > 900) {                                // a glint up the treads, then a pause
    int k = ((t - 900) / 110) % 9;
    if (k < 4) for (int x = 2 * k; x < 2 * k + 2; x++) f[6 - 2 * k] &= ~(0x80 >> x);
  }
}

// an LED strip along the top of the nook: on, it lights along its length and its light falls down onto the seat,
// shimmering; off, it goes out back along its length. Row 0: the underside of the stairs, row 7: the seat.
static void drawStrip(Face f, bool on, uint32_t t) {
  for (int x = 0; x < 8; x++) { px(f, x, 0); px(f, x, 7); }
  int n = on ? clampInt(t / 60, 0, 8) : clampInt(8 - (int32_t)(t / 50), 0, 8);   // LEDs lit along the strip
  int phase = (t / 260) % 12;
  for (int x = 0; x < n; x++) {
    px(f, x, 1);
    if (!on) continue;                                            // the light below goes the moment it's off
    uint32_t litFor = t - x * 60;                                 // how long this LED has been lit
    for (int y = 2; y < 7; y++) {
      if (litFor < (uint32_t)(y - 1) * 70) break;                 // the light reaches lower rows a moment later
      int m = y <= 3 ? 2 : y <= 5 ? 3 : 4;                        // fainter (sparser) further down
      if ((x + y + phase) % m == 0) px(f, x, y);
    }
  }
}

// a reading light: the lamp (an arm, a shade) and, on, a cone of light pouring down from it onto the seat, row by
// row, then gently shimmering; off, the cone draws back up into the shade and the lamp stays, still.
static void drawSpot(Face f, bool on, uint32_t t) {
  static const uint8_t LAMP[3] = {0b00011000, 0b00111100, 0b01111110};
  static const uint8_t CONE[5] = {0b00111100, 0b01111110, 0b11111111, 0b11111111, 0b11111111};   // rows 3-7 (7: the seat)
  for (int y = 0; y < 3; y++) f[y] |= LAMP[y];
  int rows = on ? (t < 150 ? 0 : clampInt((t - 150) / 110 + 1, 0, 5)) : clampInt(5 - (int32_t)(t / 60), 0, 5);
  int phase = (t / 450) % 2;
  for (int r = 0; r < rows; r++) {
    int y = 3 + r;
    if (y == 7) { f[y] |= CONE[r]; continue; }                     // the seat, lit
    uint8_t dots = (y + phase) % 2 ? 0b10101010 : 0b01010101;      // light, not a solid: every other dot
    f[y] |= CONE[r] & dots;
  }
}

static void drawAnim(uint32_t t) {
  Face f = {0};
  if (anim == ANIM_STEPS) drawSteps(f, animOn, t);
  else if (anim == ANIM_STRIP) drawStrip(f, animOn, t);
  else drawSpot(f, animOn, t);
  drawFace(f);
}

// ---------------------------------------------------------------- called from the firmware
static void begin() {
  pinMode(MATRIX_DIN, OUTPUT);
  pinMode(MATRIX_CLK, OUTPUT);
  pinMode(MATRIX_CS, OUTPUT);
  digitalWrite(MATRIX_CS, HIGH);
  bright = MATRIX_BRIGHTNESS;
  setup();
  memset(fb, 0, W);
  dirty = true;
  flush();
  showFace(WINK, 1200, "HEY NOVA");   // the text also shows whether the module is the right way round
}

// "Hey Nova" heard (on, with how long it waits for a command), or it went back to waiting for it
// "what is your address": the Wi-Fi signal and a tick, then e.g. "IP 192.168.1.15" scrolls by, right away (even
// in the command time: the timer comes back after). Not on the Wi-Fi: the signal with a cross, then the address
// of its own network, "NO WIFI 192.168.4.1".
static void showAddress(const char* ip, bool ok) {
  wifi = ok ? WIFI_OK : WIFI_OWN;
  wifiNews = -1;
  char msg[48];
  snprintf(msg, sizeof msg, ok ? "IP %s" : "NO WIFI %s", ip);
  showFace(ICON_WIFI, ok ? 900 : 1400, msg, ok ? ICON_TICK : ICON_X, ok ? 450 : 250);
}

// listening (after "Hey Nova") or not. It stops with `confused` when it heard someone but no command it knows.
static void setListening(bool on, uint32_t timeoutMs = 0, bool confused = false) {
  bool was = listening;
  listening = on;
  if (on) {
    if (!was) heardSinceWake = false;
    if (timeoutMs) listenMs = timeoutMs;
    listenEnd = millis() + listenMs;
    hearing = false;
    if (!was) {                          // called: a happy bounce, then the timer
      showFace(EXCITED, 700, nullptr, GRIN, 175, true);
      wobbleMs = 175;
    } else mode = LISTEN;
    brightness(MATRIX_BRIGHTNESS);
  } else if (was) {
    hearing = false;
    if (confused) {                      // shakes its head, puzzled, then "?"
      showFace(UNSURE, 1400, "?", PUZZLED, 450, true);
      wobbleAmp = 2; wobbleMs = 110;
    }
    else if (!heardSinceWake) showFace(NEUTRAL, 500);   // nobody said anything: never mind
    else if (mode == LISTEN) backToRest();               // the last change scrolls now
  }
}
// party mode on or off
static void setParty(bool on) {
  if (on == party) return;
  party = on;
  if (on) { partyFrom = millis(); tell(PARTY_HAT, "PARTY TIME", nullptr, 900); }
  else tell(CONTENT, "PARTY OVER", nullptr, 700);
}
// "what's the temperature": the thermometer fills up to it (10 C empty, 35 C full), then a face (hot: the sun,
// cold: a snowflake and a shiver, comfy: content) and the number. No sensor: it shakes its head, "NO SENSOR".
static void startGauge(uint8_t kind, float level, const uint8_t* f, const uint8_t* f2, bool shiver, const char* text) {
  gauge = kind;
  gaugeLevel = level < 0 ? 0 : level > 1 ? 1 : level;
  gaugeFrom = millis();
  gaugeFace = f; gaugeFace2 = f2; gaugeShiver = shiver;
  strlcpy(gaugeText, text, sizeof gaugeText);
  mode = GAUGE;
  brightness(MATRIX_BRIGHTNESS);
}
static void showTemperature(bool ok, float c) {
  if (!ok) {
    showFace(ICON_THERMO, 1300, "NO SENSOR", PUZZLED, 450, true);
    wobbleAmp = 2; wobbleMs = 110;
    return;
  }
  char t[16];
  snprintf(t, sizeof t, "%dC", (int)lroundf(c));
  if (c >= 28) startGauge(G_TEMP, (c - 10) / 25, SUN_A, SUN_B, false, t);
  else if (c <= 18) startGauge(G_TEMP, (c - 10) / 25, ICON_SNOW, NEUTRAL, true, t);
  else startGauge(G_TEMP, (c - 10) / 25, CONTENT, SMILE, false, t);
}
// "how bright is it": bars grow to the level (0-100), then a face (dark: the moon, dim: a bulb, bright: the sun)
// and the number. `sensor`: measured; otherwise it's how lit the house is.
static void showLight(int pct, bool sensor) {
  char t[20];
  snprintf(t, sizeof t, "%s %d%%", sensor ? "LIGHT" : "LIGHTS", pct);
  if (pct < 10) startGauge(G_LIGHT, pct / 100.0f, MOON_A, MOON_B, false, t);
  else if (pct < 60) startGauge(G_LIGHT, pct / 100.0f, ICON_BULB_ON, ICON_BULB_OFF, false, t);
  else startGauge(G_LIGHT, pct / 100.0f, SUN_A, SUN_B, false, t);
}
static void drawGauge(uint32_t now) {
  uint32_t t = now - gaugeFrom;
  float k = t >= 1200 ? 1 : t / 1200.0f;       // grows for 1.2 s
  float lv = gaugeLevel * k * (2 - k);          // easing out
  memset(fb, 0, W);
  if (gauge == G_TEMP) {
    drawRows(ICON_THERMO, (W - 8) / 2);
    int rows = (int)lroundf(lv * 4);            // the tube: rows 4 (bottom) up to 1
    int x0 = (W - 8) / 2;
    for (int r = 0; r < rows; r++) fb[x0 + 3] |= 1 << (4 - r), fb[x0 + 4] |= 1 << (4 - r);
  } else {
    int cols = (int)lroundf(lv * 8);            // bars: column i is i+1 high
    int x0 = (W - 8) / 2;
    for (int c = 0; c < cols; c++) for (int y = 7 - c; y < 8; y++) fb[x0 + c] |= 1 << y;
    if (gaugeLevel > 0 && cols == 0 && (now / 300) % 2) fb[x0] |= 1 << 7;   // a little blink for "almost nothing"
  }
  if (t >= 2000) {                              // held, then the face and the number
    showFace(gaugeFace, 1200, gaugeText, gaugeFace2, gaugeShiver ? 140 : 300, gaugeShiver);
    if (gaugeShiver) { wobbleAmp = 1; wobbleMs = 70; }
  }
}

static void goodNight() { tell(MOON_A, "GOOD NIGHT", MOON_B, 1500, 400); }
static void goodMorning() { tell(SUN_A, "GOOD MORNING", SUN_B, 1500, 300); }
static void thanks() { tell(CONTENT, "ANYTIME", HEART, 1400, 350); }

// a command was recognised: the command time starts again (windowMs: how long it waits for another one)
static void heard(uint32_t windowMs) { heardSinceWake = true; hearing = false; listenMs = windowMs; listenEnd = millis() + windowMs; }
// from the voice task, every loop: someone is talking (the bar stops), and when the command time really ends
static void setVoice(bool talking, uint32_t deadline) {
  if (!listening) return;
  hearing = talking;
  if (deadline) listenEnd = deadline;
}

static void setAnyOn(bool on) { anyOn = on; }
static void setSpeechOk(bool ok) { speechOk = ok; }

static void setWifi(uint8_t state, const char* ip) {   // the address is on the serial monitor and in the app
  (void)ip;
  if (state == wifi) return;
  wifi = state;
  MLOG("Wi-Fi: %s\n", state == WIFI_JOINING ? "joining" : state == WIFI_OK ? "joined" : "couldn't join (own network)");
  if (state == WIFI_JOINING) { wifiNews = -1; return; }   // at rest, it shows the connecting animation
  if (listening || (mode != IDLE && mode != PARTY)) { wifiNews = state; MLOG("  (the Wi-Fi news waits for the current picture or command)\n"); }
  else showWifi(state);
}

// a face for what changed, then "KITCHEN ON": the output's spoken name without "light(s)", or its name
// the room's picture: the stairs have their own; a bedroom's bed has one, two or three dots for its number
static Face roomIcon;
static const uint8_t* iconForRoom(const char* room, const char* id) {
  if (id && strstr(id, "nook")) return ICON_NOOK;      // the strip and reading lights in the nook under the stairs
  if (id && strstr(id, "stair")) return ICON_STAIRS;
  if (id && strstr(id, "carport")) return ICON_CAR;    // the security lamp over the cars
  if (!room) return ICON_HOUSE;
  if (!strcmp(room, "living")) return ICON_SOFA;
  if (!strcmp(room, "dining")) return ICON_TABLE;
  if (!strcmp(room, "kitchen")) return ICON_POT;
  if (!strcmp(room, "garage")) return ICON_CAR;
  if (!strcmp(room, "hall")) return ICON_DOOR;
  if (!strcmp(room, "bath")) return ICON_BATH;
  if (!strncmp(room, "bed", 3) && room[3] >= '1' && room[3] <= '3') {
    memcpy(roomIcon, ICON_BED, 8);
    for (int k = 0; k < room[3] - '0'; k++) roomIcon[0] |= 0b00000001 << (2 * k);   // the dots, top right
    return roomIcon;
  }
  return ICON_HOUSE;
}

// something was switched: the room, then the appliance going on (bright, lit up, moving) or off (dim, still)
static void showChange(const char* room, const char* id, bool on, uint8_t look) {
  uint32_t now = millis();
  uint32_t oldest = changeTimes[changeIdx];          // four changes ago: with this one, five
  changeTimes[changeIdx] = now ? now : 1;            // 0 means "no change yet"
  changeIdx = (changeIdx + 1) % 4;
  if (oldest && now - oldest < 3000) {               // five within 3 s: dizzy
    memset(changeTimes, 0, sizeof changeTimes);
    return tell(DIZZY, "WHOA", nullptr, 1200, 220, true);
  }
  if (look == LOOK_STEPS || look == LOOK_STRIP || look == LOOK_SPOT)
    return showPairAnim(iconForRoom(room, id), 800, look == LOOK_STEPS ? ANIM_STEPS : look == LOOK_STRIP ? ANIM_STRIP : ANIM_SPOT,
                        on, 1800);
  const uint8_t *f, *f2 = nullptr;
  uint16_t altMs = 250;
  switch (look) {
    case LOOK_FAN:  f = on ? ICON_FAN_A : ICON_FAN_A; f2 = on ? ICON_FAN_B : nullptr; altMs = 110; break;   // spins
    case LOOK_LAMP: f = on ? ICON_LAMP_ON : ICON_LAMP_OFF; f2 = on ? ICON_LAMP_ON2 : nullptr; break;
    case LOOK_MOOD: f = on ? HEART : HEART_SM; f2 = on ? HEART_SM : nullptr; break;                         // beats
    case LOOK_OTHER: f = on ? ICON_PLUG_ON : ICON_PLUG; f2 = on ? ICON_PLUG : nullptr; altMs = 300; break;
    default:        f = on ? ICON_BULB_ON : ICON_BULB_OFF; f2 = on ? ICON_BULB_RAYS : nullptr; break;        // shines
  }
  showPair(iconForRoom(room, id), 800, f, f2, 1500, altMs, !on);
}
static void showAll(bool on) {   // the whole house, then a bulb
  showPair(ICON_HOUSE, 800, on ? ICON_BULB_ON : ICON_BULB_OFF, on ? ICON_BULB_RAYS : nullptr, 1600, 250, !on);
}

static void loop() {
  uint32_t now = millis();
  if (now - lastStep < 30) return;
  lastStep = now;
  static uint32_t lastSetup = 0;
  if (now - lastSetup >= 1000) { lastSetup = now; setup(); dirty = true; }   // heal a scrambled chip
  switch (mode) {
    case FACE: {
      uint32_t t = now - faceFrom;                // frames count from when it came up, so each starts on its first
      if (anim) drawAnim(t);
      else drawFace(face2 && (t / faceAltMs) % 2 ? face2 : face, wobble ? ((t / wobbleMs) % 2 ? -wobbleAmp : wobbleAmp) : 0);
      if ((int32_t)(now - faceUntil) >= 0) {
        if (nextFace || nextAnim) {
          const uint8_t *f = nextFace, *f2 = nextFace2;
          uint8_t a = nextAnim;
          bool aOn = nextAnimOn, dim = nextDim;
          showFace(f ? f : SMILE, nextMs, nullptr, f2, nextAltMs);
          anim = a; animOn = aOn;
          if (dim) { faceDim = true; brightness(MATRIX_IDLE_BRIGHTNESS + 1); }
        }
        else if (pending[0]) scroll(pending); else backToRest();
      }
      break;
    }
    case SCROLL:
      if (now - lastScroll < 60) break;  // 60 ms a column
      lastScroll = now;
      scrollX++;
      for (int x = 0; x < W; x++) fb[x] = textColumn(scrollX + x);
      if (scrollX > textCols) backToRest();
      break;
    case LISTEN:
      if (!listening) { backToRest(); break; }
      drawListening(now);
      break;
    case GAUGE:
      drawGauge(now);
      break;
    case PARTY:
      if (!party) { backToRest(); break; }
      drawParty(now);
      break;
    case IDLE:
      if (speechOk && wifi == WIFI_OK && (int32_t)(now - nextTrick) >= 0) {   // a little trick now and then
        nextTrick = now + random(15000, 35000);
        if (!anyOn) showFace(YAWN, 1300);                // in the dark it only yawns
        else switch (random(0, 3)) {
          case 0:  showFace(LOOK_L, 2000, nullptr, LOOK_R, 500); break;   // looks around
          case 1:  showFace(TONGUE, 1000); break;
          default: showFace(WINK, 700); break;
        }
        brightness(MATRIX_IDLE_BRIGHTNESS);              // a trick, not news: it stays dim (the yawn too)
        break;
      }
      if (wifi == WIFI_JOINING) {               // connecting: the signal builds up, bar by bar, again and again
        int step = (now / 350) % 4;             // 0: the dot, 1-3: one arc more each time
        Face f;
        for (int r = 0; r < 8; r++) {
          int arc = r >= 6 ? 0 : r >= 4 ? 1 : r >= 2 ? 2 : 3;   // the dot is row 7, the arcs rows 4-5, 2-3, 0-1
          f[r] = arc <= step ? ICON_WIFI[r] : 0;
        }
        drawFace(f);
        break;
      }
      {
        uint32_t r = now - restFrom;
        if (!speechOk) drawFace(r % 3000 >= 2100 ? SAD_TEAR : SAD);
        else if (wifi == WIFI_OWN) drawFace(r % 5000 >= 4850 ? BLINK : UNSURE);
        else if (anyOn) drawFace(r % 4000 >= 3850 ? BLINK : SMILE);   // blinks every 4 s
        else drawFace(r % 3000 < 1500 ? SLEEPY : SNORE);              // breathing in, out
      }
      break;
  }
  flush();
}

}  // namespace matrix
