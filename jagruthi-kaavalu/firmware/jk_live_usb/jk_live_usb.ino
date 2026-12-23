#include <DHT.h>
#include <Preferences.h>
#include "experimental_detector.h"
#include "wifi_uplink.h"

// ==========================================
// JAAGRUTHI KAAVALU
// LIVE DASHBOARD FIRMWARE (Wi-Fi or USB serial)
// ==========================================
//
// Based on CODES/JK_07_GAS_DETECTION_TEST (the sketch that was on the board on 2026-12-16).
// Same pins, same calibration and alarm rule. Changes:
//   - Green LED ON from power-up: it means "firmware running", not "safe".
//   - Blue LED BLINKS (250 ms) while the IR sensor detects an object, OFF otherwise.
//   - Gas sampling and LED blinking are non-blocking (no delay() in loop()).
//   - Calibration is refused if a sensor reads at the bottom rail (disconnected / unpowered).
//   - After every sample one machine-readable line is printed:  @JK {json}
//     The laptop bridge (npm run bridge) reads that line; people read the block below it.
//   - 1.1.0: PROVISIONAL experimental gas / smoke anomaly detection (experimental_detector.h): absolute
//     ADC thresholds from the recorded datasets, 3 consecutive valid elevated samples after a 120 s
//     warm-up, recovery hysteresis. It ADDS to the calibrated relative alarm and never suppresses it.
//     Off until enabled with E (the choice is kept across restarts). It indicates an anomaly only:
//     it cannot confirm LPG leakage or fire.
//   - 1.2.0: optional Wi-Fi uplink (wifi_uplink.h) that posts the readings to the app itself. Exactly one
//     path uploads: with Wi-Fi on, the @JK line says "net":"wifi" and the laptop bridge only displays.
//
// Commands (Serial Monitor at 115200, or typed into the bridge window):
//   B  calculate the clean-air baseline (do this in clean air after the warm-up)
//   1  simulate a gas leakage (red LED + buzzer, reported as a software simulation)
//   0  stop the simulation
//   E  experimental anomaly detection on / off
//   X  experimental SELF-TEST: feeds 6 synthetic elevated readings to the experimental detector only, so
//      the red LED, buzzer and website alarm can be checked without gas. Reported as a test, never as a
//      real incident; the alarm then clears through the normal recovery rule on the real readings.
//   W  Wi-Fi uplink on / off (kept across restarts; off = the USB bridge uploads instead)

#define FIRMWARE_VERSION "jk-live-1.2.0"

// Gas sensor pins
#define MQ6_PIN     34
#define MQ2_PIN     35

// Other sensor pins
#define DHT_PIN     27
#define IR_PIN      14

// LED pins
#define RED_LED     33
#define GREEN_LED   23
#define BLUE_LED    19

// Active-LOW buzzer at 3.3V
#define BUZZER_PIN  26
#define BUZZER_ON   LOW
#define BUZZER_OFF  HIGH

#define DHTTYPE DHT22
DHT dht(DHT_PIN, DHTTYPE);

// ==========================================
// Calibration variables (unchanged from JK_07)
// ==========================================

int mq6Baseline = 0;
int mq2Baseline = 0;
int mq6Threshold = 0;
int mq2Threshold = 0;

long mq6Sum = 0;
long mq2Sum = 0;
int samples = 0;
int highCount = 0;

bool calibrating = false;
bool calibrated = false;
bool calibrationFailed = false;
bool simulation = false;
bool gasWarning = false;

const int CALIBRATION_SAMPLES = 20;
const unsigned long INTERVAL = 2500;
const int REQUIRED_HIGH_READINGS = 3;

// A reading at or below this is the bottom rail: sensor disconnected or unpowered
const int ADC_LOW_RAIL = 5;

// ==========================================
// Non-blocking acquisition and blinking
// ==========================================

const int ADC_SAMPLES = 20;            // averaged per reading, as in JK_07
const unsigned long ADC_GAP_MS = 5;    // 20 x 5 ms = 100 ms per reading, spread across loop passes
const unsigned long BLINK_MS = 250;

unsigned long previousMillis = 0;
bool acquiring = false;
int adcCount = 0;
long adcSum6 = 0;
long adcSum2 = 0;
unsigned long lastAdcAt = 0;

bool objectDetected = false;
bool blueOn = false;
unsigned long lastBlinkAt = 0;

unsigned long seq = 0;
char bootId[9];

// ==========================================
// Experimental anomaly detection (provisional)
// ==========================================

jkx::ExpDetector expDetector;     // thresholds: jkx::ExpConfig defaults in experimental_detector.h
bool expEnabled = false;          // persisted in NVS (namespace "jk", key "exp")
Preferences prefs;

bool expAlarm() { return expEnabled && expDetector.s.alarm; }

// Self-test (X): synthetic elevated readings for the experimental detector only (never the stored values)
const int SELF_TEST_READINGS = 6;
const int SELF_TEST_MQ6 = 760;          // above the 700 trigger, as in the lighter recordings
bool expSelfTest = false;
int selfTestLeft = 0;
bool realExpAlarm() { return expAlarm() && !expSelfTest; }

// ==========================================
// Outputs
// ==========================================

// Any of the three drives the red LED and the buzzer. They are independent: one never clears another.
bool warningActive() { return gasWarning || expAlarm() || simulation; }

void updateOutputs() {
  bool warning = warningActive();

  // Green: firmware powered and running (not a safety indication)
  digitalWrite(GREEN_LED, HIGH);

  // Red and buzzer: calibrated gas alarm, experimental anomaly, or the software simulation
  digitalWrite(RED_LED, warning ? HIGH : LOW);
  digitalWrite(BUZZER_PIN, warning ? BUZZER_ON : BUZZER_OFF);

  // Blue: blinks while an object is detected, OFF otherwise
  if (objectDetected) {
    if (millis() - lastBlinkAt >= BLINK_MS) {
      lastBlinkAt = millis();
      blueOn = !blueOn;
    }
  } else {
    blueOn = false;
    lastBlinkAt = millis();
  }
  digitalWrite(BLUE_LED, blueOn ? HIGH : LOW);
}

const char* statusText() {
  // real readings outrank the test simulation
  if (gasWarning) return "GAS_SENSOR_WARNING";
  if (realExpAlarm()) return "EXPERIMENTAL_ANOMALY";
  if (expAlarm()) return "EXPERIMENTAL_SELF_TEST";
  if (simulation) return "SIMULATED_GAS_LEAKAGE";
  if (calibrating) return "CALIBRATING";
  if (calibrationFailed) return "CALIBRATION_FAILED";
  if (!calibrated) return "WAITING_FOR_BASELINE";
  return "BELOW_TEST_THRESHOLDS";
}

jkw::Cal calibrationState() {
  if (calibrating) return jkw::CAL_CALIBRATING;
  if (calibrated) return jkw::CAL_READY;
  if (calibrationFailed) return jkw::CAL_FAILED;
  return jkw::CAL_WAITING;
}

const char* calibrationText() {
  if (calibrating) return "calibrating";
  if (calibrated) return "ready";
  if (calibrationFailed) return "failed";
  return "waiting";
}

// ==========================================
// Setup
// ==========================================

void setup() {
  // Green first: the board is powered and the firmware is starting
  pinMode(GREEN_LED, OUTPUT);
  digitalWrite(GREEN_LED, HIGH);

  // Buzzer OFF before the pin becomes an output (active LOW)
  digitalWrite(BUZZER_PIN, BUZZER_OFF);
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, BUZZER_OFF);

  pinMode(RED_LED, OUTPUT);
  pinMode(BLUE_LED, OUTPUT);
  digitalWrite(RED_LED, LOW);
  digitalWrite(BLUE_LED, LOW);

  pinMode(MQ6_PIN, INPUT);
  pinMode(MQ2_PIN, INPUT);
  pinMode(IR_PIN, INPUT);

  // A larger transmit buffer keeps Serial.print from stalling the blink timing
  Serial.setTxBufferSize(2048);
  Serial.begin(115200);

  analogReadResolution(12);
  dht.begin();

  // Identifies this power-up, so the server can tell a reboot from lost readings
  snprintf(bootId, sizeof(bootId), "%08lx", (unsigned long)esp_random());

  prefs.begin("jk", false);
  expEnabled = prefs.getBool("exp", false);

  Serial.println();
  Serial.println("================================");
  Serial.println("       JAAGRUTHI KAAVALU");
  Serial.println("   LIVE DASHBOARD FIRMWARE (USB)");
  Serial.println("================================");
  Serial.print("Firmware     : "); Serial.println(FIRMWARE_VERSION);
  Serial.println("MQ-6 / MQ-2  : INITIALIZED");
  Serial.println("DHT22        : INITIALIZED");
  Serial.println("IR SENSOR    : INITIALIZED");
  Serial.println("GREEN LED    : ON (system running)");
  Serial.println("BUZZER       : ACTIVE LOW, OFF");
  Serial.print("EXPERIMENTAL : "); Serial.println(expEnabled ? "ON (provisional anomaly detection)" : "OFF (press E to enable)");
  Serial.println("--------------------------------");
  Serial.println("Let the MQ sensors warm up (a few minutes),");
  Serial.println("then press B in clean air to set the baseline.");
  Serial.println("Gas monitoring is NOT ready until then.");
  Serial.println("--------------------------------");
  Serial.println("B - Calculate clean-air baseline");
  Serial.println("1 - Simulate gas leakage");
  Serial.println("0 - Stop simulation");
  Serial.println("E - Experimental anomaly detection on/off");
  Serial.println("X - Experimental self-test (no gas needed)");
  if (JK_HAS_WIFI) Serial.println("W - Wi-Fi uplink on/off");
  Serial.println("================================");

  // Last: the sensors, outputs and alarm are already set up and do not depend on this
  jkw::Fixed info = { FIRMWARE_VERSION, bootId, INTERVAL, REQUIRED_HIGH_READINGS,
                      expDetector.cfg.mq6Trigger, expDetector.cfg.mq2Trigger, expDetector.cfg.mq6Clear, expDetector.cfg.mq2Clear,
                      expDetector.cfg.triggerCount, expDetector.cfg.tempSupportC, expDetector.cfg.warmupMs / 1000 };
  uplink::begin(info, bootId, JK_HAS_WIFI && prefs.getBool("wifi", true));
}

// ==========================================
// Commands
// ==========================================

void handleCommands() {
  while (Serial.available()) {
    char command = Serial.read();

    if (command == 'B' || command == 'b') {
      if (warningActive()) {
        Serial.println("Calibration rejected: Warning active");
        continue;
      }
      calibrating = true;
      calibrated = false;
      calibrationFailed = false;
      samples = 0;
      mq6Sum = 0;
      mq2Sum = 0;
      highCount = 0;
      mq6Baseline = 0;
      mq2Baseline = 0;
      mq6Threshold = 0;
      mq2Threshold = 0;
      Serial.println();
      Serial.println("BASELINE CALIBRATION STARTED");
    }

    if (command == '1') {
      simulation = true;
      Serial.println();
      Serial.println("SIMULATION ENABLED");
      Serial.println("RED LED ON");
      Serial.println("BUZZER ON");
    }

    if (command == 'X' || command == 'x') {
      if (!expEnabled) { Serial.println("Self-test rejected: experimental detection is OFF (press E)"); continue; }
      if (millis() < expDetector.cfg.warmupMs) { Serial.println("Self-test rejected: wait for the 120 s warm-up"); continue; }
      if (expDetector.s.alarm || gasWarning) { Serial.println("Self-test rejected: Warning active"); continue; }
      expSelfTest = true;
      selfTestLeft = SELF_TEST_READINGS;
      Serial.println();
      Serial.println("EXPERIMENTAL SELF-TEST STARTED (synthetic readings, reported as a test)");
    }

    if (command == 'E' || command == 'e') {
      expEnabled = !expEnabled;
      expDetector.reset();
      expSelfTest = false;
      selfTestLeft = 0;
      prefs.putBool("exp", expEnabled);
      Serial.println();
      Serial.println(expEnabled ? "EXPERIMENTAL DETECTION ENABLED (provisional)" : "EXPERIMENTAL DETECTION DISABLED");
      if (expEnabled && millis() < expDetector.cfg.warmupMs) Serial.println("Active after the 120 s sensor warm-up");
    }

    if (JK_HAS_WIFI && (command == 'W' || command == 'w')) {
      bool on = !uplink::enabled;
      prefs.putBool("wifi", on);
      uplink::setEnabled(on);
      Serial.println();
      Serial.println(on ? "WI-FI UPLINK ON" : "WI-FI UPLINK OFF (use the USB bridge)");
    }

    if (command == '0') {
      simulation = false;
      if (expSelfTest) {             // stop the self-test as well
        expSelfTest = false;
        selfTestLeft = 0;
        expDetector.reset();
        Serial.println("EXPERIMENTAL SELF-TEST STOPPED");
      }
      Serial.println();
      Serial.println("SIMULATION DISABLED");
      if (gasWarning || realExpAlarm()) Serial.println("Actual sensor warning remains active");
      else Serial.println("BUZZER OFF");
    }
  }
}

// ==========================================
// One complete reading (called when 20 ADC samples are averaged)
// ==========================================

void processReading(int mq6Value, int mq2Value) {
  float temperature = dht.readTemperature();
  float humidity = dht.readHumidity();
  bool dhtValid = !(isnan(temperature) || isnan(humidity));

  // Clean-air baseline calibration (JK_07 rule)
  if (calibrating && !simulation) {
    mq6Sum += mq6Value;
    mq2Sum += mq2Value;
    samples++;
    Serial.print("Calibration sample: ");
    Serial.print(samples);
    Serial.print("/");
    Serial.println(CALIBRATION_SAMPLES);

    if (samples >= CALIBRATION_SAMPLES) {
      mq6Baseline = mq6Sum / samples;
      mq2Baseline = mq2Sum / samples;
      // Experimental threshold: baseline + 30%, minimum increase 100 ADC units
      mq6Threshold = mq6Baseline + max(100, mq6Baseline * 30 / 100);
      mq2Threshold = mq2Baseline + max(100, mq2Baseline * 30 / 100);
      calibrating = false;

      if (mq6Threshold > 4095 || mq2Threshold > 4095) {
        calibrated = false;
        calibrationFailed = true;
        Serial.println("CALIBRATION FAILED");
        Serial.println("Threshold exceeds ADC range");
        Serial.println("Check gas sensor readings");
      } else if (mq6Baseline <= ADC_LOW_RAIL || mq2Baseline <= ADC_LOW_RAIL) {
        // A baseline at 0 means no signal: thresholds would be meaningless
        calibrated = false;
        calibrationFailed = true;
        Serial.println("CALIBRATION FAILED");
        Serial.println("A gas sensor reads 0: check its wiring and 5V supply");
      } else {
        calibrated = true;
        Serial.println();
        Serial.println("================================");
        Serial.println("BASELINE CALIBRATION COMPLETE");
        Serial.print("MQ-6 Baseline  : "); Serial.println(mq6Baseline);
        Serial.print("MQ-2 Baseline  : "); Serial.println(mq2Baseline);
        Serial.print("MQ-6 Threshold : "); Serial.println(mq6Threshold);
        Serial.print("MQ-2 Threshold : "); Serial.println(mq2Threshold);
        Serial.println("================================");
      }
    }
  }

  // Experimental gas detection (JK_07 rule: three consecutive high readings)
  if (calibrated) {
    bool mq6High = mq6Value >= mq6Threshold;
    bool mq2High = mq2Value >= mq2Threshold;
    if (mq6High || mq2High) {
      if (highCount < REQUIRED_HIGH_READINGS) highCount++;
      if (highCount >= REQUIRED_HIGH_READINGS) gasWarning = true;
    } else {
      highCount = 0;
      gasWarning = false;
    }
  }

  // Experimental anomaly detection: independent of the calibrated rule above (which it never clears)
  if (expEnabled) {
    int expMq6 = mq6Value;
    if (expSelfTest && selfTestLeft > 0) { expMq6 = max(mq6Value, SELF_TEST_MQ6); selfTestLeft--; }
    const jkx::ExpState& x = expDetector.step(expMq6, mq2Value, millis(), calibrated,
                                              dhtValid ? temperature : 0.0f, dhtValid);
    if (x.triggeredNow) Serial.println(expSelfTest ? "SELF-TEST: experimental alarm raised (test only)"
                                                   : "EXPERIMENTAL ANOMALY: possible gas / smoke hazard (experimental detection)");
    if (x.clearedNow) Serial.println("Experimental anomaly cleared (readings back below the recovery levels)");
    if (expSelfTest && selfTestLeft == 0 && !x.alarm) {
      expSelfTest = false;
      Serial.println("EXPERIMENTAL SELF-TEST FINISHED");
    }
  } else {
    expDetector.reset();
  }

  updateOutputs();
  bool warning = warningActive();
  seq++;

  // ---------- Wi-Fi uplink (only queues the reading; the network task sends it) ----------
  jkw::Sample sample = { (uint32_t)seq, (uint32_t)millis(),
    (int16_t)mq6Value, (int16_t)mq2Value, (int16_t)mq6Baseline, (int16_t)mq2Baseline, (int16_t)mq6Threshold, (int16_t)mq2Threshold,
    dhtValid ? temperature : 0.0f, dhtValid ? humidity : 0.0f, statusText(), (int16_t)expDetector.s.elevatedCount,
    (uint8_t)highCount, calibrationState(), dhtValid, objectDetected, warning, objectDetected, simulation, gasWarning,
    expEnabled, expEnabled && expDetector.s.ready, expAlarm(), expDetector.s.tempSupport, expSelfTest };
  uplink::push(sample);

  // ---------- machine-readable line for the bridge ----------
  // Output states are the states this firmware is driving right now.
  char t[12], h[12];
  if (dhtValid) { dtostrf(temperature, 1, 2, t); dtostrf(humidity, 1, 2, h); }
  else { strcpy(t, "null"); strcpy(h, "null"); }
  Serial.printf("@JK {\"v\":1,\"fw\":\"%s\",\"boot\":\"%s\",\"seq\":%lu,\"up\":%lu,\"int\":%lu,"
                "\"mq6\":%d,\"mq2\":%d,\"b6\":%d,\"b2\":%d,\"t6\":%d,\"t2\":%d,"
                "\"t\":%s,\"h\":%s,\"dht\":%s,\"ir\":%s,"
                "\"g\":true,\"r\":%s,\"bl\":\"%s\",\"bz\":%s,"
                "\"hc\":%d,\"hr\":%d,\"cal\":\"%s\",\"sim\":%s,\"warn\":%s,\"st\":\"%s\","
                "\"xm\":%s,\"xi\":%s,\"xa\":%s,\"xn\":%d,\"xr\":%d,\"x6\":%d,\"x2\":%d,\"xh6\":%d,\"xh2\":%d,"
                "\"xt\":%.1f,\"xts\":%s,\"xw\":%lu,\"xs\":%s,\"net\":\"%s\"}\n",
                FIRMWARE_VERSION, bootId, seq, millis(), INTERVAL,
                mq6Value, mq2Value, mq6Baseline, mq2Baseline, mq6Threshold, mq2Threshold,
                t, h, dhtValid ? "true" : "false", objectDetected ? "true" : "false",
                warning ? "true" : "false", objectDetected ? "blinking" : "off", warning ? "true" : "false",
                highCount, REQUIRED_HIGH_READINGS, calibrationText(),
                simulation ? "true" : "false", gasWarning ? "true" : "false", statusText(),
                expEnabled ? "true" : "false", (expEnabled && expDetector.s.ready) ? "true" : "false",
                expAlarm() ? "true" : "false", expDetector.s.elevatedCount, expDetector.cfg.triggerCount,
                expDetector.cfg.mq6Trigger, expDetector.cfg.mq2Trigger, expDetector.cfg.mq6Clear, expDetector.cfg.mq2Clear,
                expDetector.cfg.tempSupportC, expDetector.s.tempSupport ? "true" : "false", expDetector.cfg.warmupMs / 1000,
                expSelfTest ? "true" : "false", uplink::enabled ? "wifi" : "usb");

  // ---------- human-readable block (as in JK_07) ----------
  Serial.println();
  Serial.println("================================");
  Serial.println("       LIVE SENSOR DATA");
  Serial.println("================================");
  Serial.print("MQ-6 ADC       : "); Serial.println(mq6Value);
  Serial.print("MQ-6 Baseline  : "); Serial.println(mq6Baseline);
  Serial.print("MQ-6 Threshold : "); Serial.println(mq6Threshold);
  Serial.print("MQ-2 ADC       : "); Serial.println(mq2Value);
  Serial.print("MQ-2 Baseline  : "); Serial.println(mq2Baseline);
  Serial.print("MQ-2 Threshold : "); Serial.println(mq2Threshold);
  Serial.println("--------------------------------");
  if (!dhtValid) {
    Serial.println("DHT22          : READ FAILED");
  } else {
    Serial.print("Temperature    : "); Serial.print(temperature); Serial.println(" C");
    Serial.print("Humidity       : "); Serial.print(humidity); Serial.println(" %");
  }
  Serial.print("IR Sensor      : "); Serial.println(objectDetected ? "OBJECT DETECTED" : "NO OBJECT");
  Serial.println("--------------------------------");
  Serial.print("Red LED        : "); Serial.println(warning ? "ON" : "OFF");
  Serial.println("Green LED      : ON");
  Serial.print("Blue LED       : "); Serial.println(objectDetected ? "BLINKING" : "OFF");
  Serial.print("Buzzer         : "); Serial.println(warning ? "ON" : "OFF");
  Serial.print("High Readings  : "); Serial.print(highCount); Serial.print("/"); Serial.println(REQUIRED_HIGH_READINGS);
  Serial.print("Experimental   : ");
  if (!expEnabled) Serial.println("OFF");
  else if (!expDetector.s.ready) Serial.println("WARMING UP / NOT READY");
  else if (expDetector.s.alarm) Serial.println(expSelfTest ? "SELF-TEST ALARM (test only)" : "ANOMALY (possible gas / smoke)");
  else { Serial.print("WATCHING "); Serial.print(expDetector.s.elevatedCount); Serial.print("/"); Serial.println(expDetector.cfg.triggerCount); }
  Serial.println("--------------------------------");
  if (JK_HAS_WIFI) { Serial.print("Wi-Fi Uplink   : "); Serial.println(uplinkText()); }
  Serial.print("System Status  : "); Serial.println(statusText());
  Serial.println("================================");
}

// ==========================================
// Main loop: never blocks
// ==========================================

void loop() {
  handleCommands();

  static UplinkState shownUplink = UP_DISABLED;
  UplinkState u = uplink::state;
  if (u != shownUplink) {
    shownUplink = u;
    Serial.printf("[wifi] %s (last HTTP status %d, %lu readings accepted)\n", uplinkText(), (int)uplink::httpCode, (unsigned long)uplink::accepted);
  }

  // IR sensor operates independently of the gas alarm
  objectDetected = digitalRead(IR_PIN) == LOW;
  updateOutputs();

  unsigned long now = millis();

  // Start a new reading every 2.5 s
  if (!acquiring && now - previousMillis >= INTERVAL) {
    previousMillis = now;
    acquiring = true;
    adcCount = 0;
    adcSum6 = 0;
    adcSum2 = 0;
    lastAdcAt = now - ADC_GAP_MS;
  }

  // Take one ADC sample of each sensor every 5 ms until 20 are averaged
  if (acquiring && now - lastAdcAt >= ADC_GAP_MS) {
    lastAdcAt = now;
    adcSum6 += analogRead(MQ6_PIN);
    adcSum2 += analogRead(MQ2_PIN);
    adcCount++;
    if (adcCount >= ADC_SAMPLES) {
      acquiring = false;
      processReading(adcSum6 / ADC_SAMPLES, adcSum2 / ADC_SAMPLES);
    }
  }
}
