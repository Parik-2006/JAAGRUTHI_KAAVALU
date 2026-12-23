// Experimental warning logic. Must stay identical to lib/domain/detection.ts
// (checked by firmware/test/detection_test.cpp and tests/unit/detection.test.ts).
// Values are raw 12-bit ADC counts, NOT gas concentration. Thresholds are demonstration
// parameters, not validated LPG safety limits.
#pragma once
#include <stdint.h>

namespace jk {

constexpr int ADC_MAX = 4095;
constexpr int CONSECUTIVE_REQUIRED = 3;
constexpr int STUCK_RUN = 12;
constexpr int SATURATION_MARGIN = 5;

enum class Validity : uint8_t { Ok, SaturatedHigh, SaturatedLow, Stuck, Missing };

inline int thresholdFor(int baseline) {
  int pct = (baseline * 30) / 100;   // integer 30 %, same as Math.floor in TS for non-negative values
  return baseline + (pct > 100 ? pct : 100);
}

struct SensorState {
  int baseline = 0, threshold = 0, consecutive = 0, lastValue = -1, sameRun = 0;
  void init(int b) { baseline = b; threshold = thresholdFor(b); consecutive = 0; lastValue = -1; sameRun = 0; }
};

inline Validity classify(int value, int sameRun) {
  if (value < 0) return Validity::Missing;
  if (value >= ADC_MAX - SATURATION_MARGIN) return Validity::SaturatedHigh;
  if (value <= SATURATION_MARGIN) return Validity::SaturatedLow;
  if (sameRun >= STUCK_RUN) return Validity::Stuck;
  return Validity::Ok;
}

struct SensorStep { Validity validity; bool abnormal; };

inline SensorStep stepSensor(SensorState& s, int value) {
  s.sameRun = (value >= 0 && value == s.lastValue) ? s.sameRun + 1 : 0;
  Validity v = classify(value, s.sameRun);
  bool abnormal = v == Validity::SaturatedHigh || (v == Validity::Ok && value > s.threshold);
  if (abnormal) s.consecutive++;
  else if (v == Validity::Ok) s.consecutive = 0;   // invalid readings neither count nor reset
  s.lastValue = value;
  return {v, abnormal};
}

struct Detector {
  SensorState mq6, mq2;
  bool warning = false;
  void init(int b6, int b2) { mq6.init(b6); mq2.init(b2); warning = false; }

  struct Result { bool warning, raisedNow, clearedNow, fault; Validity v6, v2; };

  // value < 0 means "no reading". One call per 2.5 s sample.
  Result step(int v6, int v2) {
    SensorStep a = stepSensor(mq6, v6), b = stepSensor(mq2, v2);
    bool trigger = mq6.consecutive >= CONSECUTIVE_REQUIRED || mq2.consecutive >= CONSECUTIVE_REQUIRED;
    bool bothNormal = a.validity == Validity::Ok && !a.abnormal && b.validity == Validity::Ok && !b.abnormal;
    bool prev = warning;
    warning = prev ? !bothNormal : trigger;
    auto bad = [](Validity v) { return v != Validity::Ok && v != Validity::SaturatedHigh; };
    return {warning, warning && !prev, !warning && prev, bad(a.validity) || bad(b.validity), a.validity, b.validity};
  }
};

}  // namespace jk
