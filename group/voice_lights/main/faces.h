#pragma once

/*
 * 8x8 bitmaps. One byte per row, top row first, bit 7 = leftmost pixel.
 * Only included by display.c.
 */

#include <stdint.h>

// ---------- Faces ----------
static const uint8_t FACE_SMILE[8] = {
    0b00000000,
    0b01100110,
    0b01100110,
    0b00000000,
    0b10000001,
    0b01000010,
    0b00111100,
    0b00000000,
};

static const uint8_t FACE_BLINK[8] = {
    0b00000000,
    0b00000000,
    0b01100110,
    0b00000000,
    0b10000001,
    0b01000010,
    0b00111100,
    0b00000000,
};

static const uint8_t FACE_LOOK_LEFT[8] = {
    0b00000000,
    0b11001100,
    0b11001100,
    0b00000000,
    0b10000001,
    0b01000010,
    0b00111100,
    0b00000000,
};

static const uint8_t FACE_LOOK_RIGHT[8] = {
    0b00000000,
    0b00110011,
    0b00110011,
    0b00000000,
    0b10000001,
    0b01000010,
    0b00111100,
    0b00000000,
};

static const uint8_t FACE_LOOK_UP[8] = {
    0b01100110,
    0b01100110,
    0b00000000,
    0b00000000,
    0b10000001,
    0b01000010,
    0b00111100,
    0b00000000,
};

static const uint8_t FACE_WINK[8] = {
    0b00000000,
    0b00000110,
    0b01100110,
    0b00000000,
    0b10000001,
    0b01000010,
    0b00111100,
    0b00000000,
};

static const uint8_t FACE_HAPPY[8] = {   // ^ ^ eyes
    0b00000000,
    0b01000010,
    0b10100101,
    0b00000000,
    0b10000001,
    0b01000010,
    0b00111100,
    0b00000000,
};

static const uint8_t FACE_CONTENT[8] = { // closed, relaxed eyes
    0b00000000,
    0b00000000,
    0b10100101,
    0b01000010,
    0b00000000,
    0b00100100,
    0b00011000,
    0b00000000,
};

static const uint8_t FACE_EXCITED_A[8] = { // ^ ^ eyes, big open grin
    0b01000010,
    0b10100101,
    0b00000000,
    0b11111111,
    0b10000001,
    0b01000010,
    0b00111100,
    0b00000000,
};

static const uint8_t FACE_EXCITED_B[8] = { // same, bounced down one row
    0b00000000,
    0b01000010,
    0b10100101,
    0b00000000,
    0b11111111,
    0b10000001,
    0b01000010,
    0b00111100,
};

static const uint8_t FACE_EXCITED_WOW[8] = { // wide eyes, open mouth
    0b11100111,
    0b10100101,
    0b11100111,
    0b00000000,
    0b01111110,
    0b01000010,
    0b00111100,
    0b00000000,
};

static const uint8_t FACE_CONFUSED[8] = {
    0b00000000,
    0b01100110,
    0b01100110,
    0b00000000,
    0b00000000,
    0b00100100,
    0b01011010,
    0b00000000,
};

static const uint8_t ICON_QUESTION[8] = {
    0b00111100,
    0b01100110,
    0b00000110,
    0b00001100,
    0b00011000,
    0b00011000,
    0b00000000,
    0b00011000,
};

static const uint8_t FACE_TONGUE[8] = {
    0b00000000,
    0b01100110,
    0b01100110,
    0b00000000,
    0b01111110,
    0b00001100,
    0b00001100,
    0b00000000,
};

static const uint8_t FACE_TONGUE_WINK[8] = {
    0b00000000,
    0b00000110,
    0b01100110,
    0b00000000,
    0b01111110,
    0b00001100,
    0b00001100,
    0b00000000,
};

static const uint8_t FACE_SLEEP[8] = {
    0b00000000,
    0b00000000,
    0b00000000,
    0b01100110,
    0b00000000,
    0b00000000,
    0b00011000,
    0b00000000,
};

static const uint8_t FACE_SLEEP_Z[8] = {   // snoring, with a little "z"
    0b00000111,
    0b00000010,
    0b00000111,
    0b01100110,
    0b00000000,
    0b00011000,
    0b00100100,
    0b00011000,
};

// ---------- Hearts ----------
static const uint8_t HEART_BIG[8] = {
    0b01100110,
    0b11111111,
    0b11111111,
    0b11111111,
    0b01111110,
    0b00111100,
    0b00011000,
    0b00000000,
};

static const uint8_t HEART_SMALL[8] = {
    0b00000000,
    0b00000000,
    0b00100100,
    0b01111110,
    0b01111110,
    0b00111100,
    0b00011000,
    0b00000000,
};

// ---------- Light bulb ----------
static const uint8_t BULB_DARK[8] = {
    0b00111100,
    0b01000010,
    0b10000001,
    0b10000001,
    0b01000010,
    0b00100100,
    0b00111100,
    0b00011000,
};

static const uint8_t BULB_FILAMENT[8] = {
    0b00111100,
    0b01000010,
    0b10000001,
    0b10011001,
    0b01011010,
    0b00111100,
    0b00111100,
    0b00011000,
};

static const uint8_t BULB_FILL_1[8] = {
    0b00111100,
    0b01000010,
    0b10000001,
    0b10011001,
    0b01111110,
    0b00111100,
    0b00111100,
    0b00011000,
};

static const uint8_t BULB_FILL_2[8] = {
    0b00111100,
    0b01000010,
    0b11111111,
    0b11111111,
    0b01111110,
    0b00111100,
    0b00111100,
    0b00011000,
};

static const uint8_t BULB_FULL[8] = {
    0b00111100,
    0b01111110,
    0b11111111,
    0b11111111,
    0b01111110,
    0b00111100,
    0b00111100,
    0b00011000,
};

// ---------- Light burst / sun ----------
static const uint8_t ALL_ON[8] = { 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF };
static const uint8_t BLANK[8] = { 0 };

static const uint8_t RING_1[8] = { 0x00, 0x00, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00 };
static const uint8_t RING_2[8] = { 0x00, 0x00, 0x3C, 0x24, 0x24, 0x3C, 0x00, 0x00 };
static const uint8_t RING_3[8] = { 0x00, 0x7E, 0x42, 0x42, 0x42, 0x42, 0x7E, 0x00 };
static const uint8_t RING_4[8] = { 0xFF, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0xFF };

static const uint8_t SUN_A[8] = {
    0b10011001,
    0b01000010,
    0b00111100,
    0b10111101,
    0b10111101,
    0b00111100,
    0b01000010,
    0b10011001,
};

static const uint8_t SUN_B[8] = {
    0b00011000,
    0b01011010,
    0b00111100,
    0b11111111,
    0b11111111,
    0b00111100,
    0b01011010,
    0b00011000,
};

// ---------- "Old TV switching off" collapse ----------
static const uint8_t COLLAPSE_1[8] = { 0x00, 0x00, 0x00, 0xFF, 0xFF, 0x00, 0x00, 0x00 };
static const uint8_t COLLAPSE_2[8] = { 0x00, 0x00, 0x00, 0x7E, 0x00, 0x00, 0x00, 0x00 };
static const uint8_t COLLAPSE_3[8] = { 0x00, 0x00, 0x00, 0x3C, 0x00, 0x00, 0x00, 0x00 };
static const uint8_t COLLAPSE_4[8] = { 0x00, 0x00, 0x00, 0x18, 0x00, 0x00, 0x00, 0x00 };

// ---------- More faces ----------
static const uint8_t FACE_LOVE[8] = {      // heart eyes
    0b10100101,
    0b11100111,
    0b01000010,
    0b00000000,
    0b10000001,
    0b01000010,
    0b00111100,
    0b00000000,
};

static const uint8_t FACE_COOL[8] = {      // sunglasses + smirk
    0b00000000,
    0b11111111,
    0b11100111,
    0b01100110,
    0b00000000,
    0b00000010,
    0b00111100,
    0b00000000,
};

static const uint8_t GLASSES[8] = { 0x00, 0xFF, 0xE7, 0x66, 0x00, 0x00, 0x00, 0x00 };

static const uint8_t FACE_DIZZY[8] = {     // x x eyes
    0b10100101,
    0b01000010,
    0b10100101,
    0b00000000,
    0b00000000,
    0b00100100,
    0b01011010,
    0b00000000,
};

static const uint8_t FACE_DIZZY_B[8] = {   // + + eyes
    0b01000010,
    0b11100111,
    0b01000010,
    0b00000000,
    0b00000000,
    0b00100100,
    0b01011010,
    0b00000000,
};

static const uint8_t FACE_SURPRISED[8] = {
    0b11100111,
    0b10100101,
    0b11100111,
    0b00000000,
    0b00011000,
    0b00100100,
    0b00011000,
    0b00000000,
};

static const uint8_t FACE_SAD[8] = {
    0b00000000,
    0b01100110,
    0b01100110,
    0b00000000,
    0b00000000,
    0b00111100,
    0b01000010,
    0b10000001,
};

static const uint8_t FACE_MEH[8] = {       // flat mouth
    0b00000000,
    0b01100110,
    0b01100110,
    0b00000000,
    0b00000000,
    0b01111110,
    0b00000000,
    0b00000000,
};

static const uint8_t FACE_YAWN[8] = {
    0b00000000,
    0b00000000,
    0b01100110,
    0b00011000,
    0b00100100,
    0b00100100,
    0b00100100,
    0b00011000,
};

static const uint8_t FACE_YAWN_SMALL[8] = {
    0b00000000,
    0b00000000,
    0b01100110,
    0b00000000,
    0b00011000,
    0b00011000,
    0b00000000,
    0b00000000,
};

static const uint8_t FACE_LAUGH[8] = {     // > < eyes, big grin
    0b10000001,
    0b01000010,
    0b10000001,
    0b00000000,
    0b11111111,
    0b01111110,
    0b00111100,
    0b00000000,
};

// ---------- More icons ----------
static const uint8_t ICON_MOON[8] = {
    0b00111100,
    0b01110000,
    0b11100000,
    0b11100000,
    0b11100000,
    0b11100000,
    0b01110000,
    0b00111100,
};

static const uint8_t ICON_NOTE[8] = {
    0b00001100,
    0b00001010,
    0b00001001,
    0b00001000,
    0b00001000,
    0b01111000,
    0b11111000,
    0b01110000,
};

static const uint8_t ICON_CHECK[8] = {
    0b00000000,
    0b00000001,
    0b00000011,
    0b10000110,
    0b11001100,
    0b01111000,
    0b00110000,
    0b00000000,
};

static const uint8_t SWITCH_UP[8] = {
    0b00111100,
    0b01000010,
    0b01011010,
    0b01011010,
    0b01000010,
    0b01000010,
    0b01000010,
    0b00111100,
};

static const uint8_t SWITCH_DOWN[8] = {
    0b00111100,
    0b01000010,
    0b01000010,
    0b01000010,
    0b01011010,
    0b01011010,
    0b01000010,
    0b00111100,
};

// "Listening" sound waves, growing
static const uint8_t LISTEN_1[8] = { 0x00, 0x00, 0x00, 0xC0, 0xC0, 0x00, 0x00, 0x00 };
static const uint8_t LISTEN_2[8] = { 0x00, 0x00, 0x10, 0xC8, 0xC8, 0x10, 0x00, 0x00 };
static const uint8_t LISTEN_3[8] = { 0x04, 0x02, 0x11, 0xC9, 0xC9, 0x11, 0x02, 0x04 };

static const uint8_t ICON_HI[8] = {
    0b10010010,
    0b10010000,
    0b10010010,
    0b11110010,
    0b10010010,
    0b10010010,
    0b10010010,
    0b00000000,
};

static const uint8_t ICON_SOUND[8] = {     // speaker with sound waves
    0b00010000,
    0b00110100,
    0b11110010,
    0b11110010,
    0b11110010,
    0b00110100,
    0b00010000,
    0b00000000,
};

static const uint8_t ICON_MUTE[8] = {      // speaker with an X
    0b00010000,
    0b00110000,
    0b11110101,
    0b11110010,
    0b11110101,
    0b00110000,
    0b00010000,
    0b00000000,
};
