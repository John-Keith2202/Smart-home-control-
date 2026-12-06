#pragma once

#include "driver/gpio.h"

/*
 * Pin map for an ESP32-S3 N8R8 board (8 MB flash, 8 MB octal PSRAM).
 * GPIO 26-32 (flash) and 33-37 (octal PSRAM) are taken on this module -- don't use them.
 */

// ---- INMP441 I2S MEMS microphone (L/R pin -> GND) ----
#define MIC_I2S_BCLK_GPIO       GPIO_NUM_5      // INMP441 SCK
#define MIC_I2S_WS_GPIO         GPIO_NUM_6      // INMP441 WS
#define MIC_I2S_DIN_GPIO        GPIO_NUM_4      // INMP441 SD
#define MIC_SAMPLE_SHIFT        14              // 32-bit mic sample -> 16-bit. Lower = louder (12..16)

// ---- MAX7219 8x8 LED matrix ----
#define MATRIX_DIN_GPIO         GPIO_NUM_11
#define MATRIX_CLK_GPIO         GPIO_NUM_12
#define MATRIX_CS_GPIO          GPIO_NUM_10
#define MATRIX_NUM_MODULES      1               // chained 8x8 modules (4-in-1 board = 4); all show the same face
#define MATRIX_ROTATION         1               // 0/1/2/3 = 0/90/180/270 degrees clockwise
#define MATRIX_MIRROR           0               // 1 = flip left/right
#define MATRIX_BRIGHTNESS       4               // normal brightness, 0..15
#define NIGHT_BRIGHTNESS        2               // idle brightness while the lights are off

// ---- Light output (relay module, MOSFET or LED) ----
#define LIGHT_GPIO              GPIO_NUM_7
#define LIGHT_ACTIVE_LEVEL      1               // most cheap relay boards switch on LOW: set to 0

// ---- Buzzer ----
#define BUZZER_GPIO             GPIO_NUM_21
#define BUZZER_PASSIVE          0               // 1 = passive buzzer (plays tunes), 0 = active buzzer (plain beeps)
#define BUZZER_VOLUME           100              // 1..100 %. If an active buzzer sounds rough or goes silent, use 100

// ---- Behaviour ----
#define COMMAND_TIMEOUT_MS      6000            // how long to listen for a command after the wake word
#define IDLE_PLAYFUL_AFTER_MS   20000           // idle time before the playful animations start
#define PLAYFUL_GAP_MIN_MS      6000            // pause between playful animations while still idle
#define PLAYFUL_GAP_MAX_MS      12000
#define DOZE_AFTER_MS           180000          // no voice activity this long -> the face falls asleep
