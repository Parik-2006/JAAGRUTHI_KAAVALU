// Jaagruthi Kaavalu: Wi-Fi uplink. Runs in its own task on core 0, so sampling, LEDs, buzzer and the alarm
// rules in loop() (core 1) never wait for the network and work the same with no network at all.
//
// Wi-Fi settings and device credentials come from secrets.h (git-ignored, written by `npm run firmware:flash`).
// Without that file the sketch is USB only. The task never prints (it could cut an @JK line in half): it sets
// `state`, and loop() reports the changes.
#pragma once
#include "telemetry_body.h"

enum UplinkState : uint8_t { UP_DISABLED, UP_CONNECTING, UP_ONLINE, UP_OK, UP_UNPAIRED, UP_SERVER_ERROR, UP_REJECTED };

#if __has_include("secrets.h")
#include "secrets.h"
#include <WiFi.h>
#include <HTTPClient.h>
#include <sys/time.h>
#define JK_HAS_WIFI 1

namespace uplink {

const int RING = 240;                 // 10 minutes at 2.5 s; older readings are dropped (the server flags the gap)
const int BATCH = 20;
const size_t BODY_CAP = 11000;

jkw::Sample ring[RING];
int head = 0, count = 0;              // head = oldest
portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
jkw::Fixed fixedInfo;
char bootId[20];
volatile bool enabled = false;
volatile UplinkState state = UP_DISABLED;
volatile int httpCode = 0;            // last HTTP status, or a negative HTTPClient error
volatile uint32_t accepted = 0;

void push(const jkw::Sample& s) {     // called by loop(); never blocks
  if (!enabled) return;
  portENTER_CRITICAL(&mux);
  if (count == RING) { head = (head + 1) % RING; count--; }
  ring[(head + count) % RING] = s;
  count++;
  portEXIT_CRITICAL(&mux);
}
int peek(jkw::Sample* out) {          // oldest readings that may share one upload
  int n = 0;
  portENTER_CRITICAL(&mux);
  while (n < count && n < BATCH) {
    const jkw::Sample& s = ring[(head + n) % RING];
    if (n && !jkw::sameBatch(out[0], s)) break;
    out[n++] = s;
  }
  portEXIT_CRITICAL(&mux);
  return n;
}
void dropThrough(uint32_t seq) {      // by sequence: the ring may have wrapped during the upload
  portENTER_CRITICAL(&mux);
  while (count && ring[head].seq <= seq) { head = (head + 1) % RING; count--; }
  portEXIT_CRITICAL(&mux);
}
void clear() { portENTER_CRITICAL(&mux); count = 0; portEXIT_CRITICAL(&mux); }

uint64_t epochMs() {
  struct timeval tv; gettimeofday(&tv, nullptr);
  return tv.tv_sec > 1700000000 ? (uint64_t)tv.tv_sec * 1000ULL + tv.tv_usec / 1000 : 0;
}

void task(void*) {
  static jkw::Sample batch[BATCH];
  static char body[BODY_CAP];
  uint32_t waitMs = 0, lastBegin = 0;
  bool started = false;
  for (;;) {
    if (!enabled) {
      if (started) { WiFi.disconnect(true); WiFi.mode(WIFI_OFF); started = false; }
      state = UP_DISABLED;
      vTaskDelay(pdMS_TO_TICKS(250));
      continue;
    }
    if (WiFi.status() != WL_CONNECTED) {
      state = UP_CONNECTING;
      if (!started || millis() - lastBegin > 20000) {
        WiFi.persistent(false);
        WiFi.mode(WIFI_STA);
        WiFi.setSleep(false);
        WiFi.begin(JK_WIFI_SSID, JK_WIFI_PASSWORD);
        if (!started) configTime(0, 0, "pool.ntp.org", "time.google.com");   // UTC
        started = true;
        lastBegin = millis();
      }
      vTaskDelay(pdMS_TO_TICKS(500));
      continue;
    }
    if (state == UP_CONNECTING || state == UP_DISABLED) state = UP_ONLINE;
    int n = peek(batch);
    if (!n) { vTaskDelay(pdMS_TO_TICKS(100)); continue; }

    size_t len = jkw::buildBody(body, sizeof(body), fixedInfo, batch, n, millis(), epochMs(), WiFi.RSSI());
    uint32_t last = batch[n - 1].seq;
    if (!len) { dropThrough(last); continue; }   // cannot happen with BATCH x BODY_CAP; never loop on it

    int code = -1;
    bool unpaired = false;
    {
      WiFiClient client;
      HTTPClient http;
      http.setConnectTimeout(4000);
      http.setTimeout(8000);
      if (http.begin(client, JK_API_BASE "/api/device/telemetry")) {
        http.addHeader("content-type", "application/json");
        http.addHeader("authorization", "Bearer " JK_DEVICE_ID "." JK_DEVICE_SECRET);
        code = http.POST((uint8_t*)body, len);
        if (code == 200) unpaired = http.getString().indexOf("\"paired\":false") >= 0;
        http.end();
      }
    }
    httpCode = code;
    if (code >= 200 && code < 300) {
      dropThrough(last);
      accepted += n;
      state = unpaired ? UP_UNPAIRED : UP_OK;
      waitMs = 0;
    } else if (code == 400) {                    // a malformed batch would be refused forever
      dropThrough(last);
      state = UP_SERVER_ERROR;
    } else if (code == 401) {                    // wrong or replaced credential: do not hammer the server
      state = UP_REJECTED;
      waitMs = 60000;
    } else {
      state = UP_SERVER_ERROR;
      waitMs = waitMs ? min(waitMs * 2, (uint32_t)30000) : 2000;
    }
    for (uint32_t t0 = millis(); enabled && millis() - t0 < waitMs;) vTaskDelay(pdMS_TO_TICKS(100));
  }
}

void begin(const jkw::Fixed& f, const char* boot, bool on) {
  snprintf(bootId, sizeof(bootId), "wifi-%s", boot);
  fixedInfo = f;
  fixedInfo.bootId = bootId;
  enabled = on;
  xTaskCreatePinnedToCore(task, "uplink", 10240, nullptr, 1, nullptr, 0);
}
void setEnabled(bool on) { clear(); enabled = on; }

}  // namespace uplink

#else   // USB-only build: same interface, no network code
#define JK_HAS_WIFI 0
namespace uplink {
const bool enabled = false;
const UplinkState state = UP_DISABLED;
const int httpCode = 0;
const uint32_t accepted = 0;
inline void push(const jkw::Sample&) {}
inline void begin(const jkw::Fixed&, const char*, bool) {}
inline void setEnabled(bool) {}
}
#endif

inline const char* uplinkText() {
  switch (uplink::state) {
    case UP_CONNECTING: return "CONNECTING TO WI-FI";
    case UP_ONLINE: return "WI-FI CONNECTED";
    case UP_OK: return "UPLOADING (server accepted)";
    case UP_UNPAIRED: return "NOT PAIRED (server discards readings)";
    case UP_SERVER_ERROR: return "APP NOT REACHABLE / ERROR (retrying, readings kept)";
    case UP_REJECTED: return "DEVICE CREDENTIALS REJECTED";
    default: return "OFF";
  }
}
