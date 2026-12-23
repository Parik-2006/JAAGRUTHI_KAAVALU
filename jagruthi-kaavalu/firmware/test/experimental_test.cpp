// Host-side test and CSV replay for firmware/jk_live_usb/experimental_detector.h.
// Build: g++ -std=c++14 -I../jk_live_usb experimental_test.cpp -o experimental_test
// Run:   experimental_test                     -> built-in rule checks
//        experimental_test a.csv b.csv ...     -> rule checks, then one line per file:
//                                                 <file>|<alarm per sample as 0/1>|<incident starts>
// scripts/validate-experimental.ts compares that output with the TypeScript mirror.
#include <cassert>
#include <climits>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>
#include "experimental_detector.h"
using namespace jkx;

static void checks() {
  ExpConfig c;
  assert(c.mq6Trigger == 700 && c.mq2Trigger == 1800 && c.mq6Clear == 650 && c.mq2Clear == 1650);
  assert(c.triggerCount == 3 && c.clearCount == 4 && c.warmupMs == 120000UL && !c.requireBaseline);

  // three consecutive elevated valid samples raise the alarm, two do not
  { ExpDetector d; d.step(710, 900, 200000, false, 27, true); d.step(710, 900, 202500, false, 27, true);
    assert(!d.s.alarm); d.step(400, 1900, 205000, false, 27, true); assert(d.s.alarm && d.s.triggeredNow); }
  // warm-up: the MQ-2 power-on transient never counts
  { ExpDetector d; for (int i = 0; i < 10; i++) d.step(400, 3000, 5000 + i * 2500, false, 26, true);
    assert(!d.s.alarm && !d.s.ready); }
  // a disconnected sensor (bottom rail) breaks the streak
  { ExpDetector d; d.step(800, 900, 200000, false, 27, true); d.step(800, 900, 202500, false, 27, true);
    d.step(800, 0, 205000, false, 27, true); d.step(800, 900, 207500, false, 27, true); assert(!d.s.alarm); }
  // hysteresis: between clear and trigger keeps the alarm; four samples below clear end it
  { ExpDetector d; for (int i = 0; i < 3; i++) d.step(800, 900, 200000 + i * 2500, false, 27, true);
    for (int i = 0; i < 10; i++) d.step(680, 900, 210000 + i * 2500, false, 27, true); assert(d.s.alarm);
    for (int i = 0; i < 3; i++) d.step(500, 1000, 240000 + i * 2500, false, 27, true); assert(d.s.alarm);
    d.step(500, 1000, 250000, false, 27, true); assert(!d.s.alarm && d.s.clearedNow); }
  // temperature is evidence only
  { ExpDetector d; for (int i = 0; i < 5; i++) d.step(400, 900, 200000 + i * 2500, false, 45, true);
    assert(!d.s.alarm && d.s.tempSupport); }
  // baseline requirement (off by default) blocks detection when enabled
  { ExpDetector d; d.cfg.requireBaseline = true; for (int i = 0; i < 5; i++) d.step(900, 900, 200000, false, 27, true);
    assert(!d.s.alarm); }
}

static std::vector<std::string> split(const std::string& s) {
  std::vector<std::string> out; std::string cur; std::stringstream ss(s);
  while (std::getline(ss, cur, ',')) out.push_back(cur);
  if (!s.empty() && s.back() == ',') out.push_back("");
  return out;
}

static void replayFile(const char* path) {
  std::ifstream in(path);
  if (!in) { std::fprintf(stderr, "cannot open %s\n", path); std::exit(2); }
  std::string line; std::getline(in, line);
  if (!line.empty() && line.back() == '\r') line.pop_back();
  std::vector<std::string> head = split(line);
  auto col = [&](const char* n) { for (size_t i = 0; i < head.size(); i++) if (head[i] == n) return (int)i; return -1; };
  int cU = col("sample_uptime_ms"), c6 = col("mq6_adc"), c2 = col("mq2_adc"), cT = col("temperature_c"), cC = col("calibration_state");
  ExpDetector d; std::string alarms, starts;
  int idx = 0;
  while (std::getline(in, line)) {
    if (!line.empty() && line.back() == '\r') line.pop_back();
    if (line.find_first_not_of(" \t") == std::string::npos) continue;
    std::vector<std::string> v = split(line);
    unsigned long up = (cU >= 0 && !v[cU].empty()) ? std::strtoul(v[cU].c_str(), nullptr, 10) : ULONG_MAX;
    bool tOk = cT >= 0 && !v[cT].empty();
    float t = tOk ? std::strtof(v[cT].c_str(), nullptr) : 0.0f;
    const ExpState& s = d.step(std::atoi(v[c6].c_str()), std::atoi(v[c2].c_str()), up, cC >= 0 && v[cC] == "calibrated", t, tOk);
    alarms += s.alarm ? '1' : '0';
    if (s.triggeredNow) { if (!starts.empty()) starts += ','; starts += std::to_string(idx); }
    idx++;
  }
  std::printf("%s|%s|%s\n", path, alarms.c_str(), starts.c_str());
}

int main(int argc, char** argv) {
  checks();
  for (int i = 1; i < argc; i++) replayFile(argv[i]);
  if (argc == 1) std::printf("experimental detector: all checks passed\n");
  return 0;
}
