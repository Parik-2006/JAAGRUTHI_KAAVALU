// Jaagruthi Kaavalu: PROVISIONAL gas / smoke anomaly detector (experimental prototype mode).
//
// Pure C++ (no Arduino calls), so the same file runs in the firmware and in the host replay test
// (firmware/test/experimental_test.cpp). The TypeScript mirror is src/lib/domain/experimental-detection.ts;
// `npm run validate:experimental` replays the recorded DATASET CSVs through both and compares them.
//
// Absolute ADC thresholds derived from the recorded datasets (normal air, IR hand, two lighter
// experiments; analysis in docs/hardware/EXPERIMENTAL_DETECTION.md). They indicate an ANOMALY only:
// MQ-6 / MQ-2 cannot confirm LPG leakage or fire. Temperature is supporting evidence and never triggers
// or clears the alarm on its own.
//
// Rules (one call per completed reading):
//   * valid sample  = both gas ADCs above the bottom rail and the warm-up time has elapsed
//                     (and, if requireBaseline, the clean-air baseline is set);
//   * an invalid sample neither counts towards triggering nor towards clearing (both streaks restart);
//   * trigger       = triggerCount consecutive valid samples with MQ-6 >= mq6Trigger OR MQ-2 >= mq2Trigger;
//   * clear         = clearCount consecutive valid samples with MQ-6 < mq6Clear AND MQ-2 < mq2Clear
//                     (hysteresis: readings between the clear and trigger levels keep the alarm latched).
#pragma once

namespace jkx {

struct ExpConfig {
  int mq6Trigger = 700;            // ADC (12-bit)
  int mq2Trigger = 1800;
  int mq6Clear = 650;              // recovery hysteresis
  int mq2Clear = 1650;
  float tempSupportC = 30.0f;      // supporting evidence only
  int triggerCount = 3;
  int clearCount = 4;
  unsigned long warmupMs = 120000; // MQ-2 power-on transient lasts ~30 s in the normal-air recording
  bool requireBaseline = false;
  int adcLowRail = 5;
};

struct ExpState {
  bool ready = false;              // last sample was valid (initialized, sensors connected)
  bool alarm = false;
  int elevatedCount = 0;           // capped at triggerCount
  int clearStreak = 0;
  bool tempSupport = false;        // temperature >= tempSupportC (evidence only)
  bool triggeredNow = false;       // this sample raised the alarm
  bool clearedNow = false;         // this sample cleared the alarm
};

class ExpDetector {
 public:
  ExpConfig cfg;
  ExpState s;

  void reset() { s = ExpState(); }

  // tempC: pass a NaN-free value and tempValid=false when the DHT read failed.
  const ExpState& step(int mq6, int mq2, unsigned long uptimeMs, bool baselineReady, float tempC, bool tempValid) {
    s.triggeredNow = false;
    s.clearedNow = false;
    s.tempSupport = tempValid && tempC >= cfg.tempSupportC;
    bool valid = mq6 > cfg.adcLowRail && mq2 > cfg.adcLowRail && uptimeMs >= cfg.warmupMs &&
                 (!cfg.requireBaseline || baselineReady);
    s.ready = valid;
    if (!valid) {
      s.elevatedCount = 0;
      s.clearStreak = 0;
      return s;
    }
    bool elevated = mq6 >= cfg.mq6Trigger || mq2 >= cfg.mq2Trigger;
    if (elevated) {
      s.clearStreak = 0;
      if (s.elevatedCount < cfg.triggerCount) s.elevatedCount++;
      if (s.elevatedCount >= cfg.triggerCount && !s.alarm) { s.alarm = true; s.triggeredNow = true; }
      return s;
    }
    s.elevatedCount = 0;
    if (s.alarm) {
      if (mq6 < cfg.mq6Clear && mq2 < cfg.mq2Clear) {
        if (++s.clearStreak >= cfg.clearCount) { s.alarm = false; s.clearStreak = 0; s.clearedNow = true; }
      } else {
        s.clearStreak = 0;
      }
    }
    return s;
  }
};

}  // namespace jkx
