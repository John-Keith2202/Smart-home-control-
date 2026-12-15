// The Luganda command model: TensorFlow Lite Micro, run on 3 s of audio after "Hey Nova".
//
//   audio (16 kHz, int16) → audio_preprocessor_int8 (Espressif's micro_speech front end: 30 ms frames every 20 ms,
//   40 values each, noise suppression, gain control) → kws_model.h (a small DS-CNN, int8) → one of the phrases
//
// Both are trained/used exactly the same way on the laptop (IEEE/tools/luganda-kws): the preprocessor's state is
// reset before each window, as it is here.
#pragma once
#include <Arduino.h>
#include "esp_heap_caps.h"
#include "tensorflow/lite/micro/micro_interpreter.h"
#include "tensorflow/lite/micro/micro_mutable_op_resolver.h"
#include "tensorflow/lite/micro/schema/schema_generated.h"
#include "audio_preprocessor_int8_model_data.h"
#include "kws_model.h"

namespace kws {

static const int RATE = 16000, FRAME = 480, STRIDE = 320;
static const int WINDOW = FRAME + (KWS_FRAMES - 1) * STRIDE;    // samples the model looks at (3 s)

static tflite::MicroInterpreter* pre = nullptr;   // features
static tflite::MicroInterpreter* net = nullptr;   // the phrases
static bool ready = false;

struct Result { int label; float p; float second; int secondLabel; uint32_t ms; };

static uint8_t* arena(size_t n) {                  // PSRAM: the activations don't fit in internal RAM
  return (uint8_t*)heap_caps_aligned_alloc(16, n, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
}

static bool begin() {
  static tflite::MicroMutableOpResolver<18> preOps;
  preOps.AddReshape(); preOps.AddCast(); preOps.AddStridedSlice(); preOps.AddConcatenation(); preOps.AddMul();
  preOps.AddAdd(); preOps.AddDiv(); preOps.AddMinimum(); preOps.AddMaximum(); preOps.AddWindow(); preOps.AddFftAutoScale();
  preOps.AddRfft(); preOps.AddEnergy(); preOps.AddFilterBank(); preOps.AddFilterBankSquareRoot();
  preOps.AddFilterBankSpectralSubtraction(); preOps.AddPCAN(); preOps.AddFilterBankLog();
  static tflite::MicroMutableOpResolver<6> netOps;          // what train.py's model uses (+ Reshape, harmless)
  netOps.AddConv2D(); netOps.AddDepthwiseConv2D(); netOps.AddMean(); netOps.AddFullyConnected(); netOps.AddSoftmax();
  netOps.AddReshape();

  const tflite::Model* pm = tflite::GetModel(g_audio_preprocessor_int8_tflite);
  const tflite::Model* nm = tflite::GetModel(KWS_MODEL);
  if (pm->version() != TFLITE_SCHEMA_VERSION || nm->version() != TFLITE_SCHEMA_VERSION) {
    Serial.println("[kws] model schema version doesn't match TFLite Micro"); return false;
  }
  const size_t preArena = 16 * 1024, netArena = 300 * 1024;
  uint8_t* a = arena(preArena); uint8_t* b = arena(netArena);
  if (!a || !b) { Serial.println("[kws] no PSRAM for the models"); return false; }
  static tflite::MicroInterpreter p(pm, preOps, a, preArena);
  static tflite::MicroInterpreter n(nm, netOps, b, netArena);
  if (p.AllocateTensors() != kTfLiteOk || n.AllocateTensors() != kTfLiteOk) {
    Serial.println("[kws] AllocateTensors failed (an operator missing from kws.h, or the arena too small)"); return false;
  }
  pre = &p; net = &n;
  if (net->input(0)->bytes != (size_t)(KWS_FRAMES * KWS_FEATURES) || net->output(0)->bytes != (size_t)KWS_CLASSES) {
    Serial.println("[kws] the model's shape isn't what kws_model.h says"); return false;
  }
  Serial.printf("[kws] Luganda command model: %u bytes, %d phrases, arena %u bytes used\n", (unsigned)sizeof(KWS_MODEL),
                KWS_CLASSES - 2, (unsigned)net->arena_used_bytes());
  ready = true;
  return true;
}

// audio: WINDOW samples. Fills the label (index into KWS_LABELS) and how sure it is.
static Result classify(const int16_t* audio) {
  uint32_t t0 = millis();
  Result r{-1, 0, 0, -1, 0};
  if (!ready) return r;
  pre->Reset();                                        // a fresh noise estimate for every window, as in training
  int8_t* in = net->input(0)->data.int8;
  int16_t* pin = pre->input(0)->data.i16;
  for (int f = 0; f < KWS_FRAMES; f++) {
    memcpy(pin, audio + f * STRIDE, FRAME * sizeof(int16_t));
    if (pre->Invoke() != kTfLiteOk) return r;
    const int8_t* feat = pre->output(0)->data.int8;
    for (int k = 0; k < KWS_FEATURES; k++) {           // the preprocessor's values → the model's input quantization
      int q = (int)lroundf(feat[k] / KWS_IN_SCALE) + KWS_IN_ZERO;
      in[f * KWS_FEATURES + k] = (int8_t)(q < -128 ? -128 : q > 127 ? 127 : q);
    }
  }
  if (net->Invoke() != kTfLiteOk) return r;
  const int8_t* out = net->output(0)->data.int8;
  for (int c = 0; c < KWS_CLASSES; c++) {
    float p = (out[c] - KWS_OUT_ZERO) * KWS_OUT_SCALE;
    if (p > r.p) { r.second = r.p; r.secondLabel = r.label; r.p = p; r.label = c; }
    else if (p > r.second) { r.second = p; r.secondLabel = c; }
  }
  r.ms = millis() - t0;
  return r;
}

}  // namespace kws
