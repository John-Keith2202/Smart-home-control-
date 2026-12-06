// Log-mel spectrogram on the ESP32.
// This is a line-by-line port of log_mel() in scripts/kws_common.py.
// It must produce the same numbers, or the model will see "different" sounds
// than it was trained on (test it with: python scripts/test_features.py).
#pragma once

#include <math.h>
#include <stdint.h>

#include "model_settings.h"

class AudioFeatures {
 public:
  void begin() {
    for (int n = 0; n < kFftSize; n++) {
      window_[n] = 0.5f - 0.5f * cosf(2.0f * (float)M_PI * n / kFftSize);
    }
    for (int k = 0; k < kFftSize / 2; k++) {
      twiddle_re_[k] = cosf(2.0f * (float)M_PI * k / kFftSize);
      twiddle_im_[k] = -sinf(2.0f * (float)M_PI * k / kFftSize);
    }
  }

  // audio: kClipSamples 16-bit samples (1 second)
  // out:   kNumFrames * kNumMels normalised features (row = one 20 ms time step)
  void compute(const int16_t* audio, float* out) {
    for (int f = 0; f < kNumFrames; f++) {
      const int16_t* frame = audio + f * kHop;
      for (int n = 0; n < kFftSize; n++) {
        re_[n] = (frame[n] / 32768.0f) * window_[n];
        im_[n] = 0.0f;
      }
      fft();
      for (int k = 0; k < kNumBins; k++) {
        power_[k] = re_[k] * re_[k] + im_[k] * im_[k];
      }
      for (int m = 0; m < kNumMels; m++) {
        float energy = 0.0f;
        for (int k = 0; k < kNumBins; k++) {
          const float w = kMelFilterbank[m][k];
          if (w != 0.0f) energy += w * power_[k];
        }
        out[f * kNumMels + m] = (logf(energy + kLogEps) - kFeatureMean) / kFeatureStd;
      }
    }
  }

 private:
  // In-place iterative radix-2 FFT of re_/im_ (kFftSize must be a power of 2).
  void fft() {
    for (int i = 1, j = 0; i < kFftSize; i++) {  // bit-reversal permutation
      int bit = kFftSize >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        float t = re_[i]; re_[i] = re_[j]; re_[j] = t;
        t = im_[i]; im_[i] = im_[j]; im_[j] = t;
      }
    }
    for (int len = 2; len <= kFftSize; len <<= 1) {
      const int half = len / 2;
      const int step = kFftSize / len;
      for (int i = 0; i < kFftSize; i += len) {
        for (int k = 0; k < half; k++) {
          const float wr = twiddle_re_[k * step];
          const float wi = twiddle_im_[k * step];
          const int a = i + k, b = i + k + half;
          const float tr = re_[b] * wr - im_[b] * wi;
          const float ti = re_[b] * wi + im_[b] * wr;
          re_[b] = re_[a] - tr;
          im_[b] = im_[a] - ti;
          re_[a] += tr;
          im_[a] += ti;
        }
      }
    }
  }

  float window_[kFftSize];
  float twiddle_re_[kFftSize / 2];
  float twiddle_im_[kFftSize / 2];
  float re_[kFftSize];
  float im_[kFftSize];
  float power_[kNumBins];
};
