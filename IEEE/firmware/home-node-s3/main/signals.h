// RGB LED and active buzzer: what the board is doing, at a glance and by ear. Driven from loop() only.
//   RGB:    the mood light: the colour and brightness the app picked (the "rgb" output), and every open app's
//           background follows it. With RGB_SHOWS_VOICE it turns blue while listening after "Hey Nova" and
//           flashes green when a command is accepted, then goes back to its colour. While the mood light is
//           off, a slow red blink says the speech engine isn't running.
//           Party mode: it runs through the rainbow (the mood light's own colour comes back afterwards).
//   buzzer: one short beep on "Hey Nova", two when a command is accepted, a little tune when the party starts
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

static bool party = false;

// the "rgb" output's state; loop() shows it
static void setMood(bool on, uint8_t level, uint32_t color) { moodOn = on; moodLevel = level; moodColor = color; }

// ---------------------------------------------------------------- buzzer: a tune of beeps and gaps, played from loop()
static const uint16_t* tune = nullptr;   // ms: sound, gap, sound, gap...
static uint8_t tuneLen = 0, step = 0;
static uint32_t stepAt = 0;
static uint16_t beeps[8];
static const uint16_t BEEP_MS = 70, GAP_MS = 90;
static const uint16_t PARTY_TUNE[] = {70, 70, 70, 70, 70, 70, 220, 140, 70, 70, 320, 0};   // da-da-da daaa, da daaaa
static const uint16_t BYE_TUNE[] = {250, 120, 450, 0};

static void play(const uint16_t* steps, uint8_t n) {
  if (!BUZZER_ON) return;
  tune = steps; tuneLen = n; step = 0; stepAt = millis();
}
static void beep(uint8_t times) {
  if (times > 4) times = 4;
  for (int i = 0; i < times; i++) { beeps[2 * i] = BEEP_MS; beeps[2 * i + 1] = GAP_MS; }
  play(beeps, 2 * times);
}

// a colour round the rainbow, 0-359
static void rainbow(uint16_t h, uint8_t& r, uint8_t& g, uint8_t& b) {
  uint8_t x = (h % 60) * 255 / 60;
  switch (h / 60 % 6) {
    case 0:  r = 255; g = x; b = 0; break;
    case 1:  r = 255 - x; g = 255; b = 0; break;
    case 2:  r = 0; g = 255; b = x; break;
    case 3:  r = 0; g = 255 - x; b = 255; break;
    case 4:  r = x; g = 0; b = 255; break;
    default: r = 255; g = 0; b = 255 - x; break;
  }
}

static void setParty(bool on) {
  if (on == party) return;
  party = on;
  if (on) play(PARTY_TUNE, sizeof PARTY_TUNE / sizeof PARTY_TUNE[0]);
  else play(BYE_TUNE, sizeof BYE_TUNE / sizeof BYE_TUNE[0]);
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
  if (tune && (int32_t)(now - stepAt) >= 0) {
    if (step < tuneLen) {
      digitalWrite(BUZZER_PIN, step % 2 == 0 ? HIGH : LOW);   // even steps sound, odd ones are gaps
      stepAt = now + tune[step++];
    } else {
      digitalWrite(BUZZER_PIN, LOW);
      tune = nullptr;
    }
  }

  // RGB
  static uint8_t lr = 1, lg = 1, lb = 1;   // last colour written (start "unknown")
  uint8_t r = 0, g = 0, b = 0;
  if (RGB_SHOWS_VOICE && speechOk && (int32_t)(flashUntil - now) > 0) g = 255;   // green: command accepted
  else if (RGB_SHOWS_VOICE && speechOk && listening) { g = 60; b = 255; }        // blue: listening
  else if (party) rainbow((now / 10) % 360, r, g, b);                              // party: round the rainbow, 3.6 s
  else if (moodOn) {                                                               // the colour the app picked
    r = (uint32_t)(moodColor >> 16 & 0xFF) * moodLevel / 100;
    g = (uint32_t)(moodColor >> 8 & 0xFF) * moodLevel / 100;
    b = (uint32_t)(moodColor & 0xFF) * moodLevel / 100;
  }
  else if (!speechOk) { if ((now / 700) % 2) r = 120; }           // slow red blink
  if (r != lr || g != lg || b != lb) { rgb(r, g, b); lr = r; lg = g; lb = b; }
}

}  // namespace signals
