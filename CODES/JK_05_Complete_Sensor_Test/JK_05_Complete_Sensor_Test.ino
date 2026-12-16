
#include "DHT.h"

// Sensor pin configuration
#define DHT_PIN 4
#define DHT_TYPE DHT22

#define PIR_PIN 27
#define MQ6_PIN 34

// Initialize DHT sensor
DHT dht(DHT_PIN, DHT_TYPE);

void setup() {

  Serial.begin(115200);

  // Configure sensor pins
  pinMode(PIR_PIN, INPUT_PULLDOWN);

  analogReadResolution(12);
  analogSetPinAttenuation(MQ6_PIN, ADC_11db);

  // Start DHT sensor
  dht.begin();

  Serial.println("====================================");
  Serial.println("        JAGRUTHI KAAVALU");
  Serial.println("        COMPLETE SENSOR TEST");
  Serial.println("====================================");

  Serial.println("ESP32 Initialized Successfully");
  Serial.println("DHT22 + PIR + MQ-6");
  Serial.println("------------------------------------");
}

void loop() {

  // 1. DHT22 SENSOR
  float temperature = dht.readTemperature();
  float humidity = dht.readHumidity();

  Serial.println();
  Serial.println("========== DHT22 READINGS ==========");

  if (isnan(temperature) || isnan(humidity)) {
    Serial.println("DHT22 Reading Failed!");
    Serial.println("Check DHT22 wiring.");
  }
  else {
    Serial.print("Temperature: ");
    Serial.print(temperature);
    Serial.println(" °C");

    Serial.print("Humidity: ");
    Serial.print(humidity);
    Serial.println(" %");
  }

  // 2. PIR MOTION SENSOR
  Serial.println();
  Serial.println("========== PIR STATUS ==============");

  int motionState = digitalRead(PIR_PIN);

  if (motionState == HIGH) {
    Serial.println("MOTION DETECTED");
  }
  else {
    Serial.println("NO MOTION");
  }

  // 3. MQ-6 GAS SENSOR
  Serial.println();
  Serial.println("========== MQ-6 READINGS ===========");

  int gasValue = 0;
  unsigned long total = 0;

  // Take 10 analog readings
  for (int i = 0; i < 10; i++) {
    total += analogRead(MQ6_PIN);
    delay(10);
  }

  gasValue = total / 10;

  uint32_t voltage = analogReadMilliVolts(MQ6_PIN);

  Serial.print("MQ-6 Raw ADC Value: ");
  Serial.println(gasValue);

  Serial.print("GPIO 34 Voltage: ");
  Serial.print(voltage);
  Serial.println(" mV");

  if (gasValue >= 4000) {
    Serial.println("WARNING: ADC SATURATION!");
    Serial.println("Check MQ-6 voltage divider.");
  }

  Serial.println();
  Serial.println("====================================");
  Serial.println("Next sensor reading in 2 seconds...");
  Serial.println("====================================");

  delay(2000);
}
