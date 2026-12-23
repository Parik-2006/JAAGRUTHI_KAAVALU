/*
 * Jagruthi Kaavalu ESP32 firmware (ESP32 DevKit V1, Arduino core 2.x/3.x).
 *
 * Safety architecture
 *  - Sampling, detection, LEDs, buzzer and the (simulated) valve run in loop() on core 1 and
 *    never wait for Wi-Fi, the server, the app or a user.
 *  - All networking runs in a separate FreeRTOS task on core 0 with short timeouts.
 *  - VALVE CONTROL IS SIMULATED. Relay and solenoid integration are not validated, so
 *    VALVE_HARDWARE_VALIDATED is false and GPIO26 is held LOW (relay de-energised, which for
 *    a normally-closed valve means "closed"). The firmware tracks a virtual valve state and
 *    reports valve_mode = "simulated". Do not change this without a documented hardware test.
 *
 * Serial commands (115200 baud):  B = recalibrate baseline (20 samples)
 *   1 / 0 = software leak simulation on / off   P = request pairing code   R = status
 *   S <uuid> = tag readings with a research session id   S - = clear session
 *
 * Libraries: DHT sensor library (Adafruit), ArduinoJson 7.x
 */
#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <Preferences.h>
#include "detection.h"
#include "secrets.h"   // copy secrets.example.h -> secrets.h (git-ignored)

// ---------------------------------------------------------------- pins (finalised hardware)
constexpr int PIN_MQ6 = 34, PIN_MQ2 = 35, PIN_DHT = 27, PIN_IR = 14;
constexpr int PIN_LED_RED = 33, PIN_LED_GREEN = 23, PIN_LED_BLUE = 19;
constexpr int PIN_BUZZER = 25, PIN_RELAY = 26, PIN_BUTTON = 32;

// ---------------------------------------------------------------- configuration
constexpr char FIRMWARE_VERSION[] = "1.1.0";
constexpr uint32_t SAMPLE_MS = 2500;
constexpr int ADC_SAMPLES = 16;                  // averaged per reading
constexpr int BASELINE_SAMPLES = 20;
constexpr uint32_t UPLOAD_MS = 10000;            // batched cloud upload
constexpr uint32_t WARMUP_MS = 120000;           // MQ heater warm-up before readings are trusted
constexpr int LOCAL_COUNTDOWN_SAMPLES = 24;      // 60 s. Simulation-only until hazard analysis
constexpr bool VALVE_HARDWARE_VALIDATED = false; // see header comment
constexpr bool BUZZER_VALIDATED = false;         // buzzer troubleshooting pending
constexpr bool REQUIRE_RESTORE_AFTER_BOOT = true;// valve stays closed after power returns
constexpr bool IR_PULLS_LOW_ON_OBJECT = true;    // common IR modules output LOW when an object is detected
constexpr int RING = 240;                        // 10 min of readings kept during outages

// ---------------------------------------------------------------- state
struct Reading {
  uint32_t seq, uptimeMs; uint64_t epochMs;
  int16_t mq6, mq2; float t, h; bool ir, mq6Valid, mq2Valid, dhtValid, r, g, b, buzzer;
  char status[12];
};

DHT dht(PIN_DHT, DHT22);
Preferences prefs;
jk::Detector detector;
Reading ring[RING];
volatile uint16_t ringHead = 0, ringCount = 0;
portMUX_TYPE ringMux = portMUX_INITIALIZER_UNSPECIFIED;
uint32_t seqNo = 0;
char bootId[17];
volatile bool softwareSim = false, warmingUp = true, localWarning = false;
volatile bool valveClosed = true;                // virtual valve (closed at boot, see REQUIRE_RESTORE_AFTER_BOOT)
int countdown = -1;
char sessionId[37] = "";
int mq6Baseline = 239, mq2Baseline = 775;        // recorded reference values; recalibrate with "B"
volatile bool pendingPairRequest = false;
QueueHandle_t eventQueue;                        // immediate events for the network task

enum class Ev : uint8_t { WarningRaised, WarningCleared, SensorFault, SensorOk, DhtFailure, DhtOk, LocalIsolation, ManualShutoff, ManualRestore, Boot, Baseline };
const char* evName(Ev e) {
  switch (e) {
    case Ev::WarningRaised: return "warning_raised"; case Ev::WarningCleared: return "warning_cleared";
    case Ev::SensorFault: return "sensor_fault"; case Ev::SensorOk: return "sensor_ok";
    case Ev::DhtFailure: return "dht_failure"; case Ev::DhtOk: return "dht_ok";
    case Ev::LocalIsolation: return "local_isolation"; case Ev::ManualShutoff: return "manual_shutoff";
    case Ev::ManualRestore: return "manual_restore"; case Ev::Boot: return "boot"; default: return "baseline_updated";
  }
}
void emit(Ev e) { xQueueSend(eventQueue, &e, 0); }   // never blocks the safety loop

// ---------------------------------------------------------------- hardware helpers
int readAdcAveraged(int pin) {
  uint32_t sum = 0;
  for (int i = 0; i < ADC_SAMPLES; i++) { sum += analogRead(pin); delayMicroseconds(200); }
  return (int)(sum / ADC_SAMPLES);
}

void setValveClosed(bool closed, Ev why, bool notify = true) {
  bool changed = closed != valveClosed;
  valveClosed = closed;
  // Hardware path disabled until validated: keep the relay de-energised (valve closed) always.
  digitalWrite(PIN_RELAY, (VALVE_HARDWARE_VALIDATED && !closed) ? HIGH : LOW);
  if (changed && notify) emit(why);
}

void buzzer(bool on) {
  if (!BUZZER_VALIDATED) return;
  // Passive buzzers need a PWM tone; active buzzers only need HIGH. Tone works for both.
  if (on) tone(PIN_BUZZER, 2700); else noTone(PIN_BUZZER);
}

void calibrateBaseline() {
  Serial.println(F("[cal] measuring baseline: keep the sensors in clean air"));
  uint32_t s6 = 0, s2 = 0;
  for (int i = 0; i < BASELINE_SAMPLES; i++) { s6 += readAdcAveraged(PIN_MQ6); s2 += readAdcAveraged(PIN_MQ2); delay(SAMPLE_MS); }
  mq6Baseline = (int)lround((double)s6 / BASELINE_SAMPLES);
  mq2Baseline = (int)lround((double)s2 / BASELINE_SAMPLES);
  detector.init(mq6Baseline, mq2Baseline);
  prefs.putInt("b6", mq6Baseline); prefs.putInt("b2", mq2Baseline);
  Serial.printf("[cal] MQ-6 baseline %d threshold %d | MQ-2 baseline %d threshold %d\n",
                mq6Baseline, jk::thresholdFor(mq6Baseline), mq2Baseline, jk::thresholdFor(mq2Baseline));
  emit(Ev::Baseline);
}

// ---------------------------------------------------------------- safety loop (core 1)
uint32_t lastSample = 0, buttonDownAt = 0;
bool lastFault = false, lastDhtOk = true;

void handleButton() {
  bool down = digitalRead(PIN_BUTTON) == LOW;
  if (down && buttonDownAt == 0) buttonDownAt = millis();
  if (!down && buttonDownAt != 0) {
    uint32_t held = millis() - buttonDownAt; buttonDownAt = 0;
    if (held >= 5000) {
      // Local restoration: only by a person at the device, only when no warning is active.
      if (!localWarning) { setValveClosed(false, Ev::ManualRestore); Serial.println(F("[valve] restored locally (simulated)")); }
      else Serial.println(F("[valve] restore refused: warning active"));
    } else if (held >= 50) { setValveClosed(true, Ev::ManualShutoff); Serial.println(F("[valve] manual shut-off (simulated)")); }
  }
}

void sampleOnce() {
  Reading r{};
  r.seq = ++seqNo; r.uptimeMs = millis();
  time_t now = time(nullptr); r.epochMs = now > 1700000000 ? (uint64_t)now * 1000ULL : 0;
  int raw6 = readAdcAveraged(PIN_MQ6), raw2 = readAdcAveraged(PIN_MQ2);
  // Software leak simulation (serial "1") feeds raised values through the SAME detector.
  int v6 = softwareSim ? jk::thresholdFor(mq6Baseline) + 60 : raw6;
  int v2 = raw2;
  warmingUp = millis() < WARMUP_MS;
  auto res = detector.step(v6, v2);
  r.mq6 = raw6; r.mq2 = raw2;   // raw sensor values are always what is stored
  r.mq6Valid = res.v6 == jk::Validity::Ok || res.v6 == jk::Validity::SaturatedHigh;
  r.mq2Valid = res.v2 == jk::Validity::Ok || res.v2 == jk::Validity::SaturatedHigh;
  float t = dht.readTemperature(), h = dht.readHumidity();
  r.dhtValid = !isnan(t) && !isnan(h);
  r.t = r.dhtValid ? t : NAN; r.h = r.dhtValid ? h : NAN;
  int irRaw = digitalRead(PIN_IR);
  r.ir = IR_PULLS_LOW_ON_OBJECT ? irRaw == LOW : irRaw == HIGH;   // informational only; never affects protection

  if (res.raisedNow) { emit(Ev::WarningRaised); if (!valveClosed) countdown = LOCAL_COUNTDOWN_SAMPLES; }
  if (res.clearedNow) { emit(Ev::WarningCleared); countdown = -1; }   // clearing never reopens the valve
  if (res.warning && !res.raisedNow && countdown > 0 && --countdown == 0) {
    setValveClosed(true, Ev::LocalIsolation); countdown = -1;
    Serial.println(F("[valve] 60 s without shut-off: local isolation (simulated)"));
  }
  if (res.fault != lastFault) emit(res.fault ? Ev::SensorFault : Ev::SensorOk);
  if (r.dhtValid != lastDhtOk) emit(r.dhtValid ? Ev::DhtOk : Ev::DhtFailure);
  lastFault = res.fault; lastDhtOk = r.dhtValid; localWarning = res.warning;

  r.r = res.warning || res.fault; r.g = !res.warning && !res.fault && !warmingUp; r.b = WiFi.status() == WL_CONNECTED;
  r.buzzer = res.warning && BUZZER_VALIDATED;
  digitalWrite(PIN_LED_RED, r.r); digitalWrite(PIN_LED_GREEN, r.g); digitalWrite(PIN_LED_BLUE, r.b);
  buzzer(res.warning);
  strncpy(r.status, res.warning ? "WARNING" : res.fault ? "FAULT" : warmingUp ? "WARMUP" : "NORMAL", sizeof(r.status) - 1);

  portENTER_CRITICAL(&ringMux);
  ring[ringHead] = r; ringHead = (ringHead + 1) % RING; if (ringCount < RING) ringCount++;
  portEXIT_CRITICAL(&ringMux);
  Serial.printf("#%lu MQ6=%d MQ2=%d T=%.1f H=%.1f IR=%d %s%s valve=%s\n", (unsigned long)r.seq, raw6, raw2, r.t, r.h, r.ir, r.status,
                softwareSim ? " [SOFTWARE SIM]" : "", valveClosed ? "closed(sim)" : "open(sim)");
}

void handleSerial() {
  if (!Serial.available()) return;
  String line = Serial.readStringUntil('\n'); line.trim();
  if (line == "B") calibrateBaseline();
  else if (line == "1") { softwareSim = true; Serial.println(F("[sim] software leak simulation ON (readings tagged REAL_DURING_SOFTWARE_SIM)")); }
  else if (line == "0") { softwareSim = false; Serial.println(F("[sim] software leak simulation OFF")); }
  else if (line == "P") pendingPairRequest = true;
  else if (line.startsWith("S ")) { String id = line.substring(2); if (id == "-") sessionId[0] = 0; else strncpy(sessionId, id.c_str(), 36); Serial.printf("[lab] session=%s\n", sessionId); }
  else if (line == "R") Serial.printf("[status] fw %s boot %s wifi %d warn %d valve %s baseline %d/%d\n", FIRMWARE_VERSION, bootId,
                                      WiFi.status() == WL_CONNECTED, localWarning, valveClosed ? "closed" : "open", mq6Baseline, mq2Baseline);
}

// ---------------------------------------------------------------- network task (core 0)
WiFiClientSecure tls;
uint32_t lastUploadedSeq = 0;

bool post(const char* path, const String& body, String* response = nullptr) {
  HTTPClient http;
  String url = String(API_BASE) + path;
  bool ok = url.startsWith("https://") ? http.begin(tls, url) : http.begin(url);   // plain http only for a LAN dev server
  if (!ok) return false;
  http.setTimeout(4000);
  http.addHeader("content-type", "application/json");
  http.addHeader("authorization", String("Bearer ") + DEVICE_ID + "." + DEVICE_SECRET);
  int code = body.length() ? http.POST(body) : http.GET();
  if (response && code > 0) *response = http.getString();
  http.end();
  return code >= 200 && code < 300;
}

void sendEvent(Ev e) {
  JsonDocument d;
  d["boot_id"] = bootId; d["uptime_ms"] = millis(); d["event"] = evName(e); d["software_simulation"] = (bool)softwareSim;
  String s; serializeJson(d, s);
  post("/api/device/events", s);   // best effort; telemetry also carries local_warning for reconciliation
}

void handleCommands(JsonArrayConst cmds) {
  for (JsonObjectConst c : cmds) {
    if (strcmp(c["type"] | "", "SHUT_OFF") != 0) continue;
    setValveClosed(true, Ev::ManualShutoff, false);   // idempotent; the ack reports it
    JsonDocument a;
    a["command_id"] = c["id"]; a["nonce"] = c["nonce"]; a["result"] = "executed";
    a["relay_state"] = nullptr;   // relay not integrated: unknown
    a["valve_mode"] = VALVE_HARDWARE_VALIDATED ? "physical" : "simulated";
    String s; serializeJson(a, s);
    for (int i = 0; i < 3 && !post("/api/device/commands/ack", s); i++) vTaskDelay(pdMS_TO_TICKS(1000 << i));
    Serial.printf("[cmd] shut-off %s executed (%s)\n", (const char*)(c["id"] | "?"), VALVE_HARDWARE_VALIDATED ? "physical" : "simulated");
  }
}

void uploadBatch() {
  JsonDocument d;
  d["boot_id"] = bootId; d["firmware_version"] = FIRMWARE_VERSION; d["uptime_ms"] = millis(); d["rssi_dbm"] = WiFi.RSSI();
  d["sample_interval_ms"] = SAMPLE_MS; d["warming_up"] = (bool)warmingUp; d["local_warning"] = (bool)localWarning;
  d["software_simulation"] = (bool)softwareSim;
  d["baselines"]["mq6"] = mq6Baseline; d["baselines"]["mq2"] = mq2Baseline;
  d["thresholds"]["mq6"] = jk::thresholdFor(mq6Baseline); d["thresholds"]["mq2"] = jk::thresholdFor(mq2Baseline);
  d["valve"]["reported"] = valveClosed ? "closed" : "open"; d["valve"]["mode"] = VALVE_HARDWARE_VALIDATED ? "physical" : "simulated";
  if (sessionId[0]) d["session_id"] = sessionId;
  JsonArray arr = d["readings"].to<JsonArray>();
  uint32_t maxSeq = lastUploadedSeq;
  portENTER_CRITICAL(&ringMux);
  uint16_t count = ringCount, head = ringHead;
  portEXIT_CRITICAL(&ringMux);
  int added = 0;
  for (uint16_t i = 0; i < count && added < 60; i++) {
    const Reading& r = ring[(head + RING - count + i) % RING];
    if (r.seq <= lastUploadedSeq) continue;
    JsonObject o = arr.add<JsonObject>();
    o["seq"] = r.seq; o["uptime_ms"] = r.uptimeMs; if (r.epochMs) o["ts"] = r.epochMs;
    o["mq6"] = r.mq6; o["mq2"] = r.mq2;
    if (r.dhtValid) { o["t"] = serialized(String(r.t, 2)); o["h"] = serialized(String(r.h, 2)); } else { o["t"] = nullptr; o["h"] = nullptr; }
    o["ir"] = r.ir; o["mq6_valid"] = r.mq6Valid; o["mq2_valid"] = r.mq2Valid; o["dht_valid"] = r.dhtValid;
    o["leds"]["r"] = r.r; o["leds"]["g"] = r.g; o["leds"]["b"] = r.b;
    if (BUZZER_VALIDATED) o["buzzer"] = r.buzzer; else o["buzzer"] = nullptr;
    o["relay"] = nullptr;   // relay not integrated
    o["status"] = r.status;
    if (r.seq > maxSeq) maxSeq = r.seq; added++;
  }
  String body; serializeJson(d, body);
  String resp;
  if (post("/api/device/telemetry", body, &resp)) {
    lastUploadedSeq = maxSeq;
    JsonDocument rd;
    if (!deserializeJson(rd, resp)) handleCommands(rd["data"]["commands"].as<JsonArrayConst>());
  }
}

void requestPairingCode() {
  String resp;
  if (post("/api/device/pairing-code", "{}", &resp)) {
    JsonDocument rd; deserializeJson(rd, resp);
    Serial.printf("\n[pair] PAIRING CODE: %s  (valid %d s)\n\n", (const char*)(rd["data"]["code"] | "?"), (int)(rd["data"]["expiresInSeconds"] | 0));
  } else Serial.println(F("[pair] request failed (already paired, or offline)"));
}

void networkTask(void*) {
  if (strlen(ROOT_CA_PEM) > 0) tls.setCACert(ROOT_CA_PEM);
  else tls.setInsecure();   // DEVELOPMENT ONLY. Set ROOT_CA_PEM for any deployment.
  WiFi.mode(WIFI_STA); WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  configTime(19800, 0, "pool.ntp.org", "time.google.com");   // IST; device also sends uptime
  uint32_t lastUpload = 0;
  for (;;) {
    if (WiFi.status() != WL_CONNECTED) { vTaskDelay(pdMS_TO_TICKS(2000)); if (WiFi.status() != WL_CONNECTED) WiFi.reconnect(); continue; }
    Ev e;
    while (xQueueReceive(eventQueue, &e, 0) == pdTRUE) sendEvent(e);
    if (pendingPairRequest) { pendingPairRequest = false; requestPairingCode(); }
    if (millis() - lastUpload >= UPLOAD_MS) { lastUpload = millis(); uploadBatch(); }
    vTaskDelay(pdMS_TO_TICKS(250));
  }
}

// ---------------------------------------------------------------- setup / loop
void setup() {
  Serial.begin(115200);
  pinMode(PIN_RELAY, OUTPUT); digitalWrite(PIN_RELAY, LOW);   // first thing: relay off -> NC valve closed
  pinMode(PIN_LED_RED, OUTPUT); pinMode(PIN_LED_GREEN, OUTPUT); pinMode(PIN_LED_BLUE, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT); pinMode(PIN_BUTTON, INPUT_PULLUP); pinMode(PIN_IR, INPUT);
  analogReadResolution(12);
  analogSetPinAttenuation(PIN_MQ6, ADC_11db); analogSetPinAttenuation(PIN_MQ2, ADC_11db);
  dht.begin();
  prefs.begin("jk", false);
  mq6Baseline = prefs.getInt("b6", mq6Baseline); mq2Baseline = prefs.getInt("b2", mq2Baseline);
  detector.init(mq6Baseline, mq2Baseline);
  snprintf(bootId, sizeof(bootId), "%08lx%08lx", (unsigned long)esp_random(), (unsigned long)esp_random());
  valveClosed = REQUIRE_RESTORE_AFTER_BOOT;
  eventQueue = xQueueCreate(16, sizeof(Ev));
  emit(Ev::Boot);
  xTaskCreatePinnedToCore(networkTask, "net", 12288, nullptr, 1, nullptr, 0);
  Serial.printf("Jagruthi Kaavalu %s boot %s. Baselines MQ-6 %d, MQ-2 %d. Valve control: SIMULATED.\n",
                FIRMWARE_VERSION, bootId, mq6Baseline, mq2Baseline);
}

void loop() {
  handleSerial();
  handleButton();
  if (millis() - lastSample >= SAMPLE_MS) { lastSample = millis(); sampleOnce(); }
  delay(10);
}
