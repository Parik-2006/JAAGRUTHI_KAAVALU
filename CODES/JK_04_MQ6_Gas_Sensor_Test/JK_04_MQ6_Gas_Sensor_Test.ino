
#define MQ6_PIN 34

void setup() {
  Serial.begin(115200);

  analogReadResolution(12);
  analogSetPinAttenuation(MQ6_PIN, ADC_11db);

  Serial.println("================================");
  Serial.println("       JAGRUTHI KAAVALU");
  Serial.println("       MQ-6 LPG SENSOR TEST");
  Serial.println("================================");
}

void loop() {

  int rawValue = analogRead(MQ6_PIN);

  uint32_t voltage = analogReadMilliVolts(MQ6_PIN);

  Serial.println();

  Serial.print("MQ-6 Raw ADC: ");
  Serial.println(rawValue);

  Serial.print("GPIO 34 Voltage: ");
  Serial.print(voltage);
  Serial.println(" mV");

  if (rawValue >= 4000 || voltage >= 2450) {
    Serial.println("WARNING: ADC near or beyond measurement range");
    Serial.println("Check voltage divider!");
  }
  else {
    Serial.print("Estimated AO Voltage: ");
    Serial.print(voltage * 2.0 / 1000.0, 3);
    Serial.println(" V");
  }

  Serial.println("--------------------------------");

  delay(1000);
}
