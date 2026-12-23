// Host-side parity test for detection.h. Mirrors tests/unit/detection.test.ts.
// Build: g++ -std=c++17 -I../jagruthi_kaavalu detection_test.cpp -o detection_test && ./detection_test
#include <cassert>
#include <cstdio>
#include "detection.h"
using namespace jk;

int main() {
  assert(thresholdFor(239) == 339);
  assert(thresholdFor(775) == 1007);

  { Detector d; d.init(239, 775); bool out[6]; int seq[6] = {400, 400, 240, 400, 400, 400};
    for (int i = 0; i < 6; i++) out[i] = d.step(seq[i], 775).warning;
    bool exp[6] = {false, false, false, false, false, true};
    for (int i = 0; i < 6; i++) assert(out[i] == exp[i]); }

  { Detector d; d.init(239, 775); for (int i = 0; i < 5; i++) d.step(339, 1007); assert(!d.warning); }

  { Detector d; d.init(239, 775); d.step(400, 775); d.step(400, 775);
    auto r = d.step(0, 775); assert(r.fault); assert(d.mq6.consecutive == 2); }

  { Detector d; d.init(239, 775); Detector::Result r{};
    for (int i = 0; i < 3; i++) r = d.step(239, 4095);
    assert(r.warning && r.v2 == Validity::SaturatedHigh); }

  { Detector d; d.init(239, 775); Detector::Result r{};
    for (int i = 0; i < 14; i++) r = d.step(239, 781);
    assert(r.v2 == Validity::Stuck && r.fault); }

  { Detector d; d.init(239, 775); for (int i = 0; i < 3; i++) d.step(400, 775);
    assert(d.warning); d.step(400, 775); assert(d.warning);
    auto r = d.step(240, 775); assert(!r.warning && r.clearedNow); }

  std::puts("detection parity: all checks passed");
  return 0;
}
