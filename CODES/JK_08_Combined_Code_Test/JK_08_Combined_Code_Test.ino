
#include "DHT.h"

// ---------- PIN CONFIGURATION ----------
#define DHT_PIN       4
#define DHT_TYPE      DHT22

#define PIR_PIN       27
#define MQ6_PIN       34
#define MQ2_PIN       35

#define BUZZER_PIN    25
#define LED_PIN       26

DHT dht(DHT_PIN, DHT_TYPE);

// ---------- GAS THRESHOLDS ----------
// These are placeholders, NOT validated safety thresholds.
// Change only after observing and calibrating sensor readings.
const int MQ6_ALARM_RAW = 4095; 
const int MQ2_ALARM_RAW = 4095;

// ---------- VARIABLES ----------
unsigned long lastPrintTime = 0;
const unsigned long PRINT_INTERVAL = 2000;

void setup() {
  Serial.begin(115200);

  pinMode(PIR_PIN, INPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(LED_PIN, OUTPUT);

  digitalWrite(BUZZER_PIN, LOW);
  digitalWrite(LED_PIN, LOW);

  analogReadResolution(12);
  analogSetPinAttenuation(MQ6_PIN, ADC_11db);
  analogSetPinAttenuation(MQ2_PIN, ADC_11db);

  dht.begin();

  Serial.println("================================");
  Serial.println(" JAGRUTHI KAAVALU - SENSOR TEST");
  Serial.println(" Valve control: NOT INCLUDED");
  Serial.println("================================");

  delay(2000);
}

void loop() {

  // ---------- READ SENSORS ----------
  int mq6Value = analogRead(MQ6_PIN);
  int mq2Value = analogRead(MQ2_PIN);

  int pirValue = digitalRead(PIR_PIN);

  float temperature = dht.readTemperature();
  float humidity = dht.readHumidity();

  // ---------- GAS ALERT ----------
  bool mq6Alert = mq6Value >= MQ6_ALARM_RAW;
  bool mq2Alert = mq2Value >= MQ2_ALARM_RAW;

  bool gasAlert = mq6Alert || mq2Alert;

  // ---------- OUTPUT CONTROL ----------
  if (gasAlert) {
    digitalWrite(LED_PIN, HIGH);
    digitalWrite(BUZZER_PIN, HIGH);
  }
  else {
    digitalWrite(LED_PIN, LOW);
    digitalWrite(BUZZER_PIN, LOW);
  }

  // ---------- SERIAL MONITOR ----------
  if (millis() - lastPrintTime >= PRINT_INTERVAL) {

    lastPrintTime = millis();

    Serial.println("\n------ SENSOR READINGS ------");

    Serial.print("MQ-6 Raw Value: ");
    Serial.println(mq6Value);

    Serial.print("MQ-2 Raw Value: ");
    Serial.println(mq2Value);

    Serial.print("PIR Status: ");
    Serial.println(pirValue == HIGH ? "MOTION DETECTED" : "NO MOTION");

    if (isnan(temperature) || isnan(humidity)) {
      Serial.println("DHT22: Sensor reading failed");
    }
    else {
      Serial.print("Temperature: ");
      Serial.print(temperature);
      Serial.println(" C");

      Serial.print("Humidity: ");
      Serial.print(humidity);
      Serial.println(" %");
    }

    Serial.print("Gas Alert: ");
    Serial.println(gasAlert ? "DETECTED" : "NOT DETECTED");

    Serial.println("-----------------------------");
  }
}
