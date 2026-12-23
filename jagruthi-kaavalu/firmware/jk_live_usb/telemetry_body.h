// Jaagruthi Kaavalu: builds the POST /api/device/telemetry body for the Wi-Fi uplink.
//
// Pure C++ (no Arduino calls). It must produce the same body as scripts/bridge/protocol.ts telemetryBody():
// tests/unit/wifi-uplink.test.ts compiles this file on the laptop and compares the two field by field.
#pragma once
#include <stdint.h>
#include <stdio.h>
#include <stdarg.h>
#include <string.h>

namespace jkw {

enum Cal : uint8_t { CAL_WAITING, CAL_CALIBRATING, CAL_READY, CAL_FAILED };

// One reading plus the firmware state at that moment
struct Sample {
  uint32_t seq, up;
  int16_t mq6, mq2, b6, b2, t6, t2;
  float t, h;
  const char* status;               // always a string literal from statusText()
  int16_t expCount;
  uint8_t highCount;
  Cal cal;
  bool dht, ir, red, blue, sim, gasWarn;
  bool expEnabled, expReady, expAlarm, expTemp, expSelfTest;
};

// Values that never change while the firmware runs
struct Fixed {
  const char* firmware; const char* bootId;
  uint32_t intervalMs; int highRequired;
  int x6, x2, xh6, xh2, xr; float xt; uint32_t xw;
};

const int ADC_RAIL = 5;             // at or below: sensor disconnected / unpowered

// An upload states these once, so it may only hold readings that agree on them (protocol.ts batchKey)
inline bool sameBatch(const Sample& a, const Sample& b) {
  return a.sim == b.sim && a.cal == b.cal && a.b6 == b.b6 && a.b2 == b.b2 && a.t6 == b.t6 && a.t2 == b.t2 &&
         a.expEnabled == b.expEnabled && a.expSelfTest == b.expSelfTest;
}

struct Out {
  char* buf; size_t cap, len; bool ok;
  void add(const char* fmt, ...) {
    if (!ok) return;
    va_list ap; va_start(ap, fmt);
    int n = vsnprintf(buf + len, cap - len, fmt, ap);
    va_end(ap);
    if (n < 0 || (size_t)n >= cap - len) ok = false; else len += n;
  }
};
inline const char* tf(bool b) { return b ? "true" : "false"; }

// nowUp: millis() at the upload. nowEpochMs: 0 while the clock is not synchronised (the server then uses the
// uptime). rssi: 0 = not known. Returns the body length, or 0 if it does not fit.
inline size_t buildBody(char* buf, size_t cap, const Fixed& f, const Sample* s, int n, uint32_t nowUp, uint64_t nowEpochMs, int rssi) {
  if (n < 1) return 0;
  const Sample& z = s[n - 1];
  bool realExp = z.expAlarm && !z.expSelfTest, testExp = z.expAlarm && z.expSelfTest;
  Out o{buf, cap, 0, true};
  o.add("{\"boot_id\":\"%s\",\"firmware_version\":\"%s\",\"uptime_ms\":%lu,\"sample_interval_ms\":%lu,",
        f.bootId, f.firmware, (unsigned long)nowUp, (unsigned long)f.intervalMs);
  if (rssi < 0 && rssi >= -120) o.add("\"rssi_dbm\":%d,", rssi);
  // A software simulation only while no real rule is active: a real alarm is never filed as a test
  o.add("\"warming_up\":%s,\"local_warning\":%s,\"software_simulation\":%s,\"warning_sources\":[",
        tf(z.cal != CAL_READY), tf(z.gasWarn || z.expAlarm || z.sim), tf((z.sim || z.expSelfTest) && !z.gasWarn && !realExp));
  const char* sep = "";
  if (z.gasWarn) { o.add("%s\"relative\"", sep); sep = ","; }
  if (realExp)   { o.add("%s\"experimental\"", sep); sep = ","; }
  if (testExp)   { o.add("%s\"experimental_self_test\"", sep); sep = ","; }
  if (z.sim)     { o.add("%s\"simulation\"", sep); }
  o.add("],\"experimental\":{\"enabled\":%s,\"mq6\":%d,\"mq2\":%d,\"mq6_clear\":%d,\"mq2_clear\":%d,\"required\":%d,\"temp_c\":%.1f,\"warmup_s\":%lu},",
        tf(z.expEnabled), f.x6, f.x2, f.xh6, f.xh2, f.xr, (double)f.xt, (unsigned long)f.xw);
  o.add("\"baselines\":{\"mq6\":%d,\"mq2\":%d},\"thresholds\":{\"mq6\":%d,\"mq2\":%d},", z.b6, z.b2, z.t6, z.t2);
  o.add("\"valve\":{\"reported\":\"unknown\",\"mode\":\"simulated\"},\"readings\":[");   // no valve or relay fitted
  for (int i = 0; i < n; i++) {
    const Sample& r = s[i];
    bool dht = r.dht && r.t >= -40 && r.t <= 85 && r.h >= 0 && r.h <= 100;
    o.add("%s{\"seq\":%lu,\"uptime_ms\":%lu,", i ? "," : "", (unsigned long)r.seq, (unsigned long)r.up);
    if (nowEpochMs) {               // printed in two parts: newlib-nano has no %llu
      uint64_t ts = nowEpochMs - (uint32_t)(nowUp - r.up);
      o.add("\"ts\":%lu%03lu,", (unsigned long)(ts / 1000), (unsigned long)(ts % 1000));
    }
    o.add("\"mq6\":%d,\"mq2\":%d,", r.mq6, r.mq2);
    if (dht) o.add("\"t\":%.2f,\"h\":%.2f,", (double)r.t, (double)r.h); else o.add("\"t\":null,\"h\":null,");
    o.add("\"ir\":%s,\"mq6_valid\":%s,\"mq2_valid\":%s,\"dht_valid\":%s,", tf(r.ir), tf(r.mq6 > ADC_RAIL), tf(r.mq2 > ADC_RAIL), tf(dht));
    o.add("\"leds\":{\"r\":%s,\"g\":true,\"b\":%s},\"buzzer\":%s,\"relay\":null,\"status\":\"%s\",", tf(r.red), tf(r.blue), tf(r.red), r.status);
    o.add("\"blue_mode\":\"%s\",\"high_count\":%d,\"high_required\":%d,\"baseline_ready\":%s,",
          r.blue ? "blinking" : "off", r.highCount, f.highRequired, tf(r.cal == CAL_READY));
    o.add("\"exp\":{\"enabled\":%s,\"ready\":%s,\"alarm\":%s,\"count\":%d,\"temp_support\":%s}}",
          tf(r.expEnabled), tf(r.expReady), tf(r.expAlarm), r.expCount > 100 ? 100 : r.expCount, tf(r.expTemp));
  }
  o.add("]}");
  return o.ok ? o.len : 0;
}

}  // namespace jkw
