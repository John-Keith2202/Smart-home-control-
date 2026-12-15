// HomeNode S3 sensors: a DHT11 or DHT22 (temperature and humidity; DHT_TYPE in board.h) and a light sensor (an LDR), both optional.
//
// The PCB has neither. Wire them like this and they're picked up by themselves:
//   DHT11 / DHT22    + to 3.3 V, - to GND, data to GPIO 41 (DHT_PIN), with a 10 kΩ from data to 3.3 V
//                    (the 3-pin modules have that resistor already)
//   LDR              set LIGHT_SENSOR_PIN to an ADC1 pin (GPIO 1-10; on this PCB they're all outputs or the RGB
//                    LED, so free one first): LDR from 3.3 V to the pin, 10 kΩ from the pin to GND
//
//   BH1750 (lux)     VCC to 3.3 V, GND to GND, SDA to GPIO 39 (BH1750_SDA), SCL to GPIO 48 (BH1750_SCL),
//                    ADDR to GND or left open. The app's light/dark theme follows it (board.h: THEME_*_LUX).
//
// With no light sensor, "how bright is it" tells the lighting level in the house instead: how many lights are on
// and how far each is turned up (main.cpp works it out).
#pragma once
#include <Arduino.h>
#include <Wire.h>
#include "board.h"

namespace sensors {

static float tempC = NAN, humidity = NAN;
static uint32_t readAt = 0;     // when the last good reading came
static uint8_t fails = 0;
static const char* dhtWhy = "";   // where the last reading failed

// a reading that's no older than 15 s
static bool tempOk() { return DHT_PIN >= 0 && !isnan(tempC) && millis() - readAt < 15000; }

// waits while the pin stays at `level`; how long that took (µs), or -1 after `limit` µs
static int32_t waitWhile(int level, uint32_t limit) {
  uint32_t start = micros();
  while (digitalRead(DHT_PIN) == level)
    if (micros() - start > limit) return -1;
  return micros() - start;
}

#ifndef DHT_TYPE
#define DHT_TYPE 22
#endif
#define DHT_NAME (DHT_TYPE == 11 ? "DHT11" : "DHT22")

// one reading (about 5 ms after the start pulse; neither sensor may be read more often than every 2 s)
static bool readDht(float& t, float& h) {
  if (DHT_PIN < 0) return false;
  uint8_t d[5] = {0};
  pinMode(DHT_PIN, OUTPUT);
  digitalWrite(DHT_PIN, LOW);
  delay(DHT_TYPE == 11 ? 20 : 2);              // start: a DHT11 needs over 18 ms low, a DHT22 over 1 ms
  static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
  bool ok = true;
  portENTER_CRITICAL(&mux);                    // the bits are tens of µs long: nothing may get in between
  pinMode(DHT_PIN, INPUT_PULLUP);
  delayMicroseconds(55);                       // it waits 20-40 µs, then answers: low ~80 µs, high ~80 µs
  if (waitWhile(HIGH, 300) < 0) { ok = false; dhtWhy = "no answer at all: the pin stays high (not wired, or the wrong pin)"; }
  else if (waitWhile(LOW, 300) < 0) { ok = false; dhtWhy = "the pin stays low (data shorted to GND, or no pull-up)"; }
  else if (waitWhile(HIGH, 300) < 0) { ok = false; dhtWhy = "it answered, then stopped"; }
  int32_t lo[40], hi[40];
  for (int i = 0; i < 40; i++) lo[i] = hi[i] = -2;                      // each bit: ~50 µs low, then high ~27 µs (0) or ~70 µs (1)
  for (int i = 0; ok && i < 40; i++) {
    lo[i] = waitWhile(LOW, 300);
    hi[i] = lo[i] < 0 ? -1 : waitWhile(HIGH, 300);
    if (lo[i] < 0 || hi[i] < 0) { ok = false; dhtWhy = lo[i] < 0 ? "a bit came too slow" : "a bit came too long"; }
  }
  portEXIT_CRITICAL(&mux);
  for (int i = 0; ok && i < 40; i++) d[i / 8] = d[i / 8] << 1 | (hi[i] > lo[i]);   // longer high than low: a 1
  if (ok && (uint8_t)(d[0] + d[1] + d[2] + d[3]) != d[4]) { ok = false; dhtWhy = "the checksum is wrong (noise, or a long wire)"; }
  if (!ok) return false;
  if (DHT_TYPE == 11) {                        // DHT11: whole numbers, then tenths (bit 7 of the tenths: below 0)
    h = d[0] + d[1] / 10.0f;
    t = d[2] + (d[3] & 0x7F) / 10.0f;
    if (d[3] & 0x80) t = -t;
    return h > 0 && h <= 100 && t > -20 && t < 60;
  }
  h = (d[0] << 8 | d[1]) / 10.0f;              // DHT22: tenths, 16 bits (bit 15 of the temperature: below 0)
  t = ((d[2] & 0x7F) << 8 | d[3]) / 10.0f;
  if (d[2] & 0x80) t = -t;
  return h <= 100 && t > -40 && t < 80;
}

static bool bhFind();   // the BH1750, below

static void begin() {
  if (DHT_PIN >= 0) pinMode(DHT_PIN, INPUT_PULLUP);
  if (LIGHT_SENSOR_PIN >= 0) analogReadResolution(12);
  if (BH1750_SDA >= 0) { Wire.begin(BH1750_SDA, BH1750_SCL, 100000); Wire.setTimeOut(20); bhFind(); }
}

// ---------------------------------------------------------------- BH1750: lux, once a second
static float lux = NAN;
static uint32_t luxAt = 0;
static uint8_t bhAddr = 0;      // 0x23 (ADDR low or open) or 0x5C (ADDR high); 0 = not found (yet)

// a reading that's no older than 5 s: otherwise the app goes back to the weather for its theme
static bool luxOk() { return BH1750_SDA >= 0 && !isnan(lux) && millis() - luxAt < 5000; }

static bool bhFind() {
  for (uint8_t a : {(uint8_t)0x23, (uint8_t)0x5C}) {
    Wire.beginTransmission(a);
    Wire.write(0x01);                            // power on
    if (Wire.endTransmission() != 0) continue;
    Wire.beginTransmission(a);
    Wire.write(0x10);                            // measure continuously, 1 lux resolution, 120 ms a reading
    if (Wire.endTransmission() == 0) { bhAddr = a; return true; }
  }
  return false;
}

static void bhLoop() {
  static uint32_t last = 0, lastFind = 0;
  static uint8_t misses = 0;
  uint32_t now = millis();
  if (BH1750_SDA < 0 || now - last < 1000) return;
  last = now;
  if (!bhAddr) {                                 // not found yet, or lost: look again every 5 s
    if (now - lastFind < 5000 && lastFind) return;
    lastFind = now;
    if (bhFind()) Serial.printf("[sensor] BH1750 at 0x%02X on SDA %d / SCL %d\n", bhAddr, BH1750_SDA, BH1750_SCL);
    return;
  }
  if (Wire.requestFrom(bhAddr, (uint8_t)2) == 2) {
    uint16_t raw = Wire.read() << 8;
    raw |= Wire.read();
    if (isnan(lux)) Serial.printf("[sensor] BH1750: %.0f lux\n", raw / 1.2f);
    lux = raw / 1.2f; luxAt = now; misses = 0;
  } else if (++misses >= 3) {
    Serial.println("[sensor] the BH1750 stopped answering: the app's theme follows the weather until it's back");
    bhAddr = 0; misses = 0;
  }
}

// call from loop(): the DHT every 3 s, BH1750 every second
static void loop() {
  bhLoop();
  static uint32_t last = 0;
  uint32_t now = millis();
  if (DHT_PIN < 0 || now - last < 3000) return;
  last = now;
  float t, h;
  if (readDht(t, h)) {
    if (isnan(tempC)) Serial.printf("[sensor] %s on GPIO %d: %.1f C, %.0f%%\n", DHT_NAME, DHT_PIN, t, h);
    tempC = t; humidity = h; readAt = now; fails = 0;
  } else if (fails < 255 && ++fails == 3) {
    if (!isnan(tempC)) Serial.printf("[sensor] the %s on GPIO %d stopped answering: %s\n", DHT_NAME, DHT_PIN, dhtWhy);
    else Serial.printf("[sensor] no reading from the %s on GPIO %d: %s\n", DHT_NAME, DHT_PIN, dhtWhy);
  }
}

// the light sensor, 0-100 (bright), or -1 without one. Lux on a log scale: 10 lux ≈ 35, 100 ≈ 67, 1000+ = 100
static int lightPct() {
  if (luxOk()) return constrain((int)(100 * log10f(1 + lux) / 3), 0, 100);
  if (LIGHT_SENSOR_PIN < 0) return -1;
  return constrain(analogRead(LIGHT_SENSOR_PIN) * 100 / 4095, 0, 100);
}

}  // namespace sensors
