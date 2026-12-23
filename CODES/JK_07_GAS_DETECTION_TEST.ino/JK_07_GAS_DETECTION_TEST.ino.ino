#include <Arduino.h>
#include <DHT.h>
#include <math.h>

// JAAGRUTHI KAAVALU - JK_08 Live Dashboard (USB bench prototype)
// Keep LPG equipment disconnected. No valve or relay control.
// ADC values are raw counts, not ppm. Thresholds are experimental.
// USB telemetry is local; a separate authenticated bridge is required.

#define MQ6_PIN 34
#define MQ2_PIN 35
#define DHT_PIN 27
#define IR_PIN 14
#define RED_LED 33
#define GREEN_LED 23
#define BLUE_LED 19
#define BUZZER_PIN 26
#define BUZZER_ON LOW
#define BUZZER_OFF HIGH
#define DHTTYPE DHT22
DHT dht(DHT_PIN, DHTTYPE);

constexpr uint32_t SAMPLE_INTERVAL = 2500;
constexpr uint32_t ADC_INTERVAL = 5;
constexpr uint32_t BLUE_HALF_PERIOD = 250;
constexpr uint32_t EVENT_INTERVAL = 250;
constexpr int ADC_SAMPLES = 20;
constexpr int CALIBRATION_SAMPLES = 20;
constexpr int REQUIRED_HIGH_READINGS = 3;
constexpr int REQUIRED_LOW_READINGS = 3;
constexpr int ADC_MAX = 4095;

enum DemoMode { DEMO_NONE, DEMO_GAS, DEMO_FLAME, DEMO_COOKING };
DemoMode demo = DEMO_NONE;

int mq6Value = 0, mq2Value = 0;
int mq6Baseline = 0, mq2Baseline = 0;
int mq6Threshold = 0, mq2Threshold = 0;
long mq6Sum = 0, mq2Sum = 0;
int calibrationCount = 0, highCount = 0, lowCount = 0;
bool calibrating = false, calibrated = false, calibrationFailed = false;
bool gasWarning = false, sampleAvailable = false;
bool mq6Valid = false, mq2Valid = false;
float temperature = NAN, humidity = NAN;
bool objectDetected = false, blueOn = false;
bool redOn = false, buzzerOn = false;
bool dirty = true;
uint32_t blinkStarted = 0;
uint32_t cycleStarted = 0, lastAdcAt = 0, sampleAt = 0;
uint32_t lastFrameAt = 0, frameSeq = 0, sampleSeq = 0;
bool sampling = false;
int adcCount = 0;
long adc6Sum = 0, adc2Sum = 0;

bool validAdc(int value) {
  // Rail values are suspect, but an upper rail must not hide a high alarm.
  return value > 0 && value < ADC_MAX;
}

int testThreshold(int baseline) {
  int rise = baseline * 30 / 100;
  return baseline + (rise > 100 ? rise : 100);
}

const char* demoName() {
  switch (demo) {
    case DEMO_GAS: return "LPG_LEAK_SIMULATION";
    case DEMO_FLAME: return "FLAME_SIMULATION";
    case DEMO_COOKING: return "COOKING_SIMULATION";
    default: return "NONE";
  }
}

const char* systemStatus() {
  // Actual alarms override all demo states and diagnostics.
  if (gasWarning) return "GAS_SENSOR_WARNING";
  if (calibrating) return "CALIBRATING";
  if (calibrationFailed) return "CALIBRATION_FAILED";
  if (!calibrated) return "WAITING_FOR_BASELINE";
  if (!mq6Valid || !mq2Valid) return "GAS_SENSOR_INVALID";
  if (highCount > 0) return "ELEVATED_TEST_READINGS";
  return "BELOW_TEST_THRESHOLDS";
}

void updateOutputs(uint32_t now) {
  bool ir = digitalRead(IR_PIN) == LOW; // Original active-LOW IR module
  if (ir != objectDetected) {
    objectDetected = ir;
    blinkStarted = now;
    dirty = true;
  }
  blueOn = objectDetected && (((now - blinkStarted) / BLUE_HALF_PERIOD) % 2 == 0);
  redOn = gasWarning || demo == DEMO_GAS;
  buzzerOn = redOn;
  digitalWrite(GREEN_LED, HIGH); // Running, NOT a safety indication
  digitalWrite(BLUE_LED, blueOn ? HIGH : LOW);
  digitalWrite(RED_LED, redOn ? HIGH : LOW);
  digitalWrite(BUZZER_PIN, buzzerOn ? BUZZER_ON : BUZZER_OFF);
}

void startCalibration() {
  if (gasWarning || highCount > 0 || demo != DEMO_NONE || calibrating) {
    Serial.println("Calibration rejected: alarm, elevated reading, demo or calibration active");
    return;
  }
  // Operator must confirm clean air and manufacturer-specified stabilization.
  calibrating = true;
  calibrated = false;
  calibrationFailed = false;
  calibrationCount = 0;
  mq6Sum = mq2Sum = 0;
  mq6Baseline = mq2Baseline = mq6Threshold = mq2Threshold = 0;
  highCount = lowCount = 0;
  dirty = true;
  Serial.println("BASELINE CALIBRATION STARTED (20 samples)");
}

void processCommands() {
  while (Serial.available()) {
    char cmd = (char)Serial.read();
    if (cmd == 'B' || cmd == 'b') {
      startCalibration();
    } else if (cmd >= '0' && cmd <= '3') {
      if (calibrating && cmd != '0') {
        Serial.println("Demo rejected: calibration active");
        continue;
      }
      demo = static_cast<DemoMode>(cmd - '0');
      dirty = true;
      Serial.print("DEMO MODE: "); Serial.println(demoName());
    }
  }
}

void processGasSample() {
  mq6Valid = validAdc(mq6Value);
  mq2Valid = validAdc(mq2Value);
  if (calibrating) {
    if (!mq6Valid || !mq2Valid) {
      calibrating = false;
      calibrationFailed = true;
      Serial.println("CALIBRATION FAILED: ADC at rail; inspect sensor and wiring");
      return;
    }
    mq6Sum += mq6Value;
    mq2Sum += mq2Value;
    calibrationCount++;
    Serial.printf("Calibration sample: %d/%d\n", calibrationCount, CALIBRATION_SAMPLES);
    if (calibrationCount == CALIBRATION_SAMPLES) {
      mq6Baseline = mq6Sum / calibrationCount;
      mq2Baseline = mq2Sum / calibrationCount;
      mq6Threshold = testThreshold(mq6Baseline);
      mq2Threshold = testThreshold(mq2Baseline);
      calibrating = false;
      calibrated = validAdc(mq6Baseline) && validAdc(mq2Baseline) &&
                   mq6Threshold < ADC_MAX && mq2Threshold < ADC_MAX;
      calibrationFailed = !calibrated;
      Serial.println(calibrated ? "BASELINE CALIBRATION COMPLETE" : "CALIBRATION FAILED: insufficient ADC headroom");
    }
    // Calibration samples are not counted toward the alarm.
    return;
  }
  if (!calibrated) return;

  // Retain the original OR rule and 3 consecutive high samples.
  // Even a saturated high reading can contribute to a warning.
  bool high = mq6Value >= mq6Threshold || mq2Value >= mq2Threshold;
  if (high) {
    lowCount = 0;
    if (highCount < REQUIRED_HIGH_READINGS) highCount++;
    if (highCount >= REQUIRED_HIGH_READINGS) gasWarning = true;
  } else {
    highCount = 0;
    if (mq6Valid && mq2Valid) {
      if (lowCount < REQUIRED_LOW_READINGS) lowCount++;
      if (lowCount >= REQUIRED_LOW_READINGS) gasWarning = false;
    } else {
      // An invalid reading must never clear an existing alarm.
      lowCount = 0;
    }
  }
}

void sampleSensors(uint32_t now) {
  if (!sampling) {
    if (now - cycleStarted < SAMPLE_INTERVAL) return;
    cycleStarted = now;
    sampling = true;
    adcCount = 0;
    adc6Sum = adc2Sum = 0;
    lastAdcAt = now - ADC_INTERVAL;
  }
  if (now - lastAdcAt < ADC_INTERVAL) return;
  lastAdcAt = now;
  adc6Sum += analogRead(MQ6_PIN);
  adc2Sum += analogRead(MQ2_PIN);
  if (++adcCount < ADC_SAMPLES) return;

  mq6Value = adc6Sum / ADC_SAMPLES;
  mq2Value = adc2Sum / ADC_SAMPLES;
  // DHT22 is sampled only once per 2.5 s cycle.
  temperature = dht.readTemperature();
  humidity = dht.readHumidity();
  sampleAvailable = true;
  sampleSeq++;
  sampleAt = millis();
  sampling = false;
  processGasSample();
  dirty = true;
}

void jsonBool(bool v) { Serial.print(v ? "true" : "false"); }
void jsonInt(bool valid, int value) {
  if (valid) Serial.print(value); else Serial.print("null");
}
void jsonFloat(float value) {
  if (isfinite(value)) Serial.print(value, 2); else Serial.print("null");
}

void emitTelemetry(uint32_t now) {
  // Exactly one JSON object after this prefix, terminated by newline.
  // A bridge must bind frames to an authenticated device and timestamp receipt.
  // Frame events may share a sample_seq: do not duplicate stored ADC samples.
  Serial.print("JK_TELEMETRY {\"version\":1,\"frame_seq\":"); Serial.print(++frameSeq);
  Serial.print(",\"sample_seq\":"); Serial.print(sampleSeq);
  Serial.print(",\"uptime_ms\":"); Serial.print(now);
  Serial.print(",\"sample_uptime_ms\":");
  if (sampleAvailable) Serial.print(sampleAt); else Serial.print("null");
  Serial.print(",\"sample_available\":"); jsonBool(sampleAvailable);
  Serial.print(",\"mq6_adc\":"); jsonInt(sampleAvailable, mq6Value);
  Serial.print(",\"mq2_adc\":"); jsonInt(sampleAvailable, mq2Value);
  Serial.print(",\"mq6_valid\":"); jsonBool(mq6Valid);
  Serial.print(",\"mq2_valid\":"); jsonBool(mq2Valid);
  Serial.print(",\"mq6_baseline\":"); jsonInt(calibrated, mq6Baseline);
  Serial.print(",\"mq2_baseline\":"); jsonInt(calibrated, mq2Baseline);
  Serial.print(",\"mq6_threshold\":"); jsonInt(calibrated, mq6Threshold);
  Serial.print(",\"mq2_threshold\":"); jsonInt(calibrated, mq2Threshold);
  Serial.print(",\"temperature_c\":"); jsonFloat(temperature);
  Serial.print(",\"humidity_pct\":"); jsonFloat(humidity);
  Serial.print(",\"ir_object\":"); jsonBool(objectDetected);
  Serial.print(",\"green_led\":true,\"blue_led\":"); jsonBool(blueOn);
  Serial.print(",\"blue_mode\":\""); Serial.print(objectDetected ? "BLINKING" : "OFF");
  Serial.print("\",\"red_led\":"); jsonBool(redOn);
  Serial.print(",\"buzzer\":"); jsonBool(buzzerOn);
  Serial.print(",\"buzzer_gpio\":\""); Serial.print(buzzerOn ? "LOW" : "HIGH");
  Serial.print("\",\"calibrated\":"); jsonBool(calibrated);
  Serial.print(",\"calibrating\":"); jsonBool(calibrating);
  Serial.print(",\"calibration_samples\":"); Serial.print(calibrationCount);
  Serial.print(",\"calibration_required\":"); Serial.print(CALIBRATION_SAMPLES);
  Serial.print(",\"high_count\":"); Serial.print(highCount);
  Serial.print(",\"high_required\":"); Serial.print(REQUIRED_HIGH_READINGS);
  Serial.print(",\"physical_gas_warning\":"); jsonBool(gasWarning);
  Serial.print(",\"simulation_active\":"); jsonBool(demo != DEMO_NONE);
  Serial.print(",\"simulation_mode\":\""); Serial.print(demoName());
  Serial.print("\",\"flame_detected\":null,\"cooking_detected\":null");
  Serial.print(",\"system_status\":\""); Serial.print(systemStatus());
  Serial.println("\"}");
}

void printHumanReadings() {
  Serial.println("\n======== LIVE SENSOR DATA ========");
  Serial.printf("MQ-6 ADC       : %d\n", mq6Value);
  Serial.printf("MQ-2 ADC       : %d\n", mq2Value);
  if (calibrated) {
    Serial.printf("MQ-6 Baseline  : %d\nMQ-6 Threshold : %d\n", mq6Baseline, mq6Threshold);
    Serial.printf("MQ-2 Baseline  : %d\nMQ-2 Threshold : %d\n", mq2Baseline, mq2Threshold);
  } else {
    Serial.println("Baselines/thresholds: NOT READY");
  }
  Serial.print("Temperature    : "); jsonFloat(temperature); Serial.println(" C");
  Serial.print("Humidity       : "); jsonFloat(humidity); Serial.println(" %");
  Serial.printf("IR Sensor      : %s\n", objectDetected ? "OBJECT DETECTED" : "NO OBJECT");
  Serial.println("Green LED      : ON (system running)");
  Serial.printf("Blue LED       : %s\n", objectDetected ? "BLINKING" : "OFF");
  Serial.printf("Red LED        : %s\n", redOn ? "ON" : "OFF");
  Serial.printf("Buzzer         : %s\n", buzzerOn ? "ON" : "OFF");
  Serial.printf("High Readings  : %d/%d\n", highCount, REQUIRED_HIGH_READINGS);
  Serial.printf("System Status  : %s\n", systemStatus());
  Serial.printf("Simulation     : %s\n", demoName());
  Serial.println("==================================");
}

void setup() {
  Serial.begin(115200);
  pinMode(MQ6_PIN, INPUT); pinMode(MQ2_PIN, INPUT); pinMode(IR_PIN, INPUT);
  pinMode(RED_LED, OUTPUT); pinMode(GREEN_LED, OUTPUT); pinMode(BLUE_LED, OUTPUT);
  digitalWrite(RED_LED, LOW); digitalWrite(GREEN_LED, HIGH); digitalWrite(BLUE_LED, LOW);
  digitalWrite(BUZZER_PIN, BUZZER_OFF);
  pinMode(BUZZER_PIN, OUTPUT); digitalWrite(BUZZER_PIN, BUZZER_OFF);
  analogReadResolution(12);
  dht.begin();
  cycleStarted = millis() - SAMPLE_INTERVAL;
  lastFrameAt = millis() - EVENT_INTERVAL;
  Serial.println("\nJAAGRUTHI KAAVALU - JK_08 USB DASHBOARD");
  Serial.println("B: clean-air baseline AFTER proper sensor stabilization");
  Serial.println("1: gas alarm demo (red LED + buzzer)");
  Serial.println("2: flame demo label only; no real flame sensing");
  Serial.println("3: cooking demo label only; no real cooking classification");
  Serial.println("0: stop demo; physical alarm remains independent");
  Serial.println("Academic prototype; no real LPG actuation.");
}

void loop() {
  processCommands();
  updateOutputs(millis());
  uint32_t previousSample = sampleSeq;
  sampleSensors(millis());
  updateOutputs(millis());
  uint32_t now = millis();
  bool freshSample = previousSample != sampleSeq;
  if (freshSample || (dirty && now - lastFrameAt >= EVENT_INTERVAL)) {
    if (freshSample) printHumanReadings();
    emitTelemetry(now);
    lastFrameAt = now;
    dirty = false;
  }
}
