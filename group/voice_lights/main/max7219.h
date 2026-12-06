#pragma once

#include <stdint.h>

// A frame is 8 rows, top row first; bit 7 of each byte is the leftmost pixel.
void max7219_init(void);
void max7219_draw(const uint8_t frame[8]);
void max7219_set_brightness(uint8_t level); // 0..15
