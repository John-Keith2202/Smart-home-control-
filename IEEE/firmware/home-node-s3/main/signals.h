// RGB LED and active buzzer: what the board is doing, at a glance and by ear. Driven from loop() only.
//   RGB:    the mood light: the colour and brightness the app picked (the "rgb" output), and every open app's
//           background follows it. With RGB_SHOWS_VOICE it turns blue while listening after "Hey Nova" and
//           flashes green when a command is accepted, then goes back to its colour. While the mood light is
//           off, a slow red blink says the speech engine isn't running.
//   buzzer: one short beep on "Hey Nova", two when a command is accepted
#pragma once
#include <Arduino.h>
#include "board.h"

namespace signals {

// ---------------------------------------------------------------- RGB (PWM, 8 bit)
static void rgb(uint8_t r, uint8_t g, uint8_t b) {
  if (RGB_COMMON_ANODE) { r = 255 - r; g = 255 - g; b = 255 - b; }
  ledcWrite(RGB_PIN_R, r);
  ledcWrite(RGB_PIN_G, g);
  ledcWrite(RGB_PIN_B, b);
}

static bool listening = false, speechOk = true;
static uint32_t flashUntil = 0;
static bool moodOn = false;
static uint8_t moodLevel = 100;
static uint32_t moodColor = 0;

// the "rgb" output's state; loop() shows it
static void setMood(bool on, uint8_t level, uint32_t color) { moodOn = on; moodLevel = level; moodColor = color; }

// ---------------------------------------------------------------- buzzer: a short pattern of beeps, played from loop()
static uint8_t beepsLeft = 0;
static bool beepOn = false;
static uint32_t beepAt = 0;
static const uint32_t BEEP_MS = 70, GAP_MS = 90;

static void beep(uint8_t times) {
  if (!BUZZER_ON) return;
  beepsLeft = times;
  beepOn = false;
  beepAt = 0;   // start at the next loop
}

static void begin() {
  ledcAttach(RGB_PIN_R, 5000, 8);
  ledcAttach(RGB_PIN_G, 5000, 8);
  ledcAttach(RGB_PIN_B, 5000, 8);
  rgb(0, 0, 0);
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);
}

static void wake() { listening = true; beep(1); }
static void command() { flashUntil = millis() + 600; beep(2); }
static void timeout() { listening = false; }
static void setSpeechOk(bool ok) { speechOk = ok; }

static void loop() {
  uint32_t now = millis();

  // buzzer
  if (beepsLeft && (int32_t)(now - beepAt) >= 0) {
    beepOn = !beepOn;
    digitalWrite(BUZZER_PIN, beepOn ? HIGH : LOW);
    if (!beepOn) beepsLeft--;
    beepAt = now + (beepOn ? BEEP_MS : GAP_MS);
  }

  // RGB
  static uint8_t lr = 1, lg = 1, lb = 1;   // last colour written (start "unknown")
  uint8_t r = 0, g = 0, b = 0;
  if (RGB_SHOWS_VOICE && speechOk && (int32_t)(flashUntil - now) > 0) g = 255;   // green: command accepted
  else if (RGB_SHOWS_VOICE && speechOk && listening) { g = 60; b = 255; }        // blue: listening
  else if (moodOn) {                                                               // the colour the app picked
    r = (uint32_t)(moodColor >> 16 & 0xFF) * moodLevel / 100;
    g = (uint32_t)(moodColor >> 8 & 0xFF) * moodLevel / 100;
    b = (uint32_t)(moodColor & 0xFF) * moodLevel / 100;
  }
  else if (!speechOk) { if ((now / 700) % 2) r = 120; }           // slow red blink
  if (r != lr || g != lg || b != lb) { rgb(r, g, b); lr = r; lg = g; lb = b; }
}

}  // namespace signals
