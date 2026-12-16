#include <DHT.h>

// ==========================================
// JAGRUTHI KAAVALU - GAS DETECTION TEST
// ==========================================

// Sensor GPIO pins
#define MQ6_PIN     34
#define MQ2_PIN     35
#define DHT_PIN     27
#define IR_PIN      14

// LED GPIO pins
#define RED_LED     33
#define GREEN_LED   23
#define BLUE_LED    19

#define DHTTYPE DHT22

DHT dht(DHT_PIN, DHTTYPE);

// Baseline calibration
int mq6Baseline = 0;
int mq2Baseline = 0;

// Experimental thresholds
int mq6Threshold = 0;
int mq2Threshold = 0;

long mq6Sum = 0;
long mq2Sum = 0;

int samples = 0;
int highCount = 0;

bool calibrating = false;
bool calibrated = false;
bool simulation = false;
bool gasWarning = false;

unsigned long previousMillis = 0;

const int CALIBRATION_SAMPLES = 20;
const int INTERVAL = 2500;

// ==========================================
// Average 20 ADC readings to reduce noise
// ==========================================

int readGasSensor(int pin) {

  long sum = 0;

  for (int i = 0; i < 20; i++) {
    sum += analogRead(pin);
    delay(5);
  }

  return sum / 20;
}

// ==========================================
// Setup
// ==========================================

void setup() {

  Serial.begin(115200);

  pinMode(MQ6_PIN, INPUT);
  pinMode(MQ2_PIN, INPUT);
  pinMode(IR_PIN, INPUT);

  pinMode(RED_LED, OUTPUT);
  pinMode(GREEN_LED, OUTPUT);
  pinMode(BLUE_LED, OUTPUT);

  digitalWrite(RED_LED, LOW);
  digitalWrite(GREEN_LED, LOW);
  digitalWrite(BLUE_LED, LOW);

  analogReadResolution(12);

  dht.begin();

  Serial.println("==============================");
  Serial.println("      JAGRUTHI KAAVALU");
  Serial.println("      GAS DETECTION TEST");
  Serial.println("==============================");

  Serial.println("Allow MQ sensors to stabilize.");
  Serial.println("Commands:");
  Serial.println("B - Calculate clean-air baseline");
  Serial.println("1 - Simulate gas leakage");
  Serial.println("0 - Stop simulation");
}

// ==========================================
// Main loop
// ==========================================

void loop() {

  // Serial Monitor commands
  while (Serial.available()) {

    char command = Serial.read();

    if (command == 'B' || command == 'b') {

      calibrating = true;
      calibrated = false;

      samples = 0;
      mq6Sum = 0;
      mq2Sum = 0;
      highCount = 0;

      gasWarning = false;
      simulation = false;

      Serial.println("Baseline calculation started");
    }

    if (command == '1') {
      simulation = true;
      Serial.println("SIMULATION ENABLED");
    }

    if (command == '0') {
      simulation = false;
      Serial.println("SIMULATION DISABLED");
    }
  }

  // IR sensor operates independently
  bool objectDetected = digitalRead(IR_PIN) == LOW;

  digitalWrite(BLUE_LED, objectDetected);

  // Update warning LEDs
  bool warning = gasWarning || simulation;

  digitalWrite(RED_LED, warning);

  digitalWrite(GREEN_LED,
               calibrated && !warning);

  // Read sensors every 2.5 seconds
  if (millis() - previousMillis < INTERVAL) {
    return;
  }

  previousMillis = millis();

  int mq6Value = readGasSensor(MQ6_PIN);
  int mq2Value = readGasSensor(MQ2_PIN);

  float temperature = dht.readTemperature();
  float humidity = dht.readHumidity();

  // ========================================
  // Calculate clean-air baseline
  // ========================================

  if (calibrating) {

    mq6Sum += mq6Value;
    mq2Sum += mq2Value;

    samples++;

    Serial.print("Baseline sample: ");
    Serial.print(samples);
    Serial.print("/");
    Serial.println(CALIBRATION_SAMPLES);

    if (samples >= CALIBRATION_SAMPLES) {

      mq6Baseline = mq6Sum / samples;
      mq2Baseline = mq2Sum / samples;

      // Experimental thresholds only:
      // Baseline + 30%, minimum increase 100

      mq6Threshold = mq6Baseline +
                     max(100, mq6Baseline * 30 / 100);

      mq2Threshold = mq2Baseline +
                     max(100, mq2Baseline * 30 / 100);

      calibrating = false;
      calibrated = true;

      Serial.println("BASELINE CALCULATION COMPLETE");
    }
  }

  // ========================================
  // Experimental gas detection
  // ========================================

  if (calibrated) {

    bool mq6High = mq6Value >= mq6Threshold;
    bool mq2High = mq2Value >= mq2Threshold;

    if (mq6High || mq2High) {

      highCount++;

      // Require three consecutive high readings
      if (highCount >= 3) {
        gasWarning = true;
      }

    } else {

      highCount = 0;
      gasWarning = false;
    }
  }

  warning = gasWarning || simulation;

  digitalWrite(RED_LED, warning);

  digitalWrite(GREEN_LED,
               calibrated && !warning);

  // ========================================
  // Serial Monitor output
  // ========================================

  Serial.println("--------------------------------");

  Serial.print("MQ-6 ADC       : ");
  Serial.println(mq6Value);

  Serial.print("MQ-2 ADC       : ");
  Serial.println(mq2Value);

  Serial.print("MQ-6 Baseline  : ");
  Serial.println(mq6Baseline);

  Serial.print("MQ-2 Baseline  : ");
  Serial.println(mq2Baseline);

  Serial.print("MQ-6 Threshold : ");
  Serial.println(mq6Threshold);

  Serial.print("MQ-2 Threshold : ");
  Serial.println(mq2Threshold);

  if (isnan(temperature) || isnan(humidity)) {

    Serial.println("DHT22          : READ FAILED");

  } else {

    Serial.print("Temperature    : ");
    Serial.print(temperature);
    Serial.println(" C");

    Serial.print("Humidity       : ");
    Serial.print(humidity);
    Serial.println(" %");
  }

  Serial.print("IR Sensor      : ");
  Serial.println(objectDetected ?
                 "OBJECT DETECTED" :
                 "NO OBJECT");

  Serial.print("System Status  : ");

  if (simulation) {
    Serial.println("SIMULATED LEAKAGE");
  } else if (calibrating) {
    Serial.println("CALIBRATING");
  } else if (!calibrated) {
    Serial.println("WAITING FOR BASELINE");
  } else if (gasWarning) {
    Serial.println("GAS SENSOR WARNING");
  } else {
    Serial.println("BELOW TEST THRESHOLDS");
  }

  Serial.println("--------------------------------");
}