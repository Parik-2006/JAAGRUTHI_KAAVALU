#include <DHT.h>

// GPIO Configuration
#define MQ6_PIN     34
#define MQ2_PIN     35
#define BUZZER_PIN  25
#define DHT_PIN     27
#define IR_PIN      14

#define DHTTYPE DHT22

// Change to LOW if buzzer is active LOW
#define BUZZER_ON HIGH
#define BUZZER_OFF LOW

DHT dht(DHT_PIN, DHTTYPE);

void setup() {
  Serial.begin(115200);

  pinMode(MQ6_PIN, INPUT);
  pinMode(MQ2_PIN, INPUT);
  pinMode(IR_PIN, INPUT);
  pinMode(BUZZER_PIN, OUTPUT);

  digitalWrite(BUZZER_PIN, BUZZER_OFF);

  analogReadResolution(12);

  dht.begin();

  Serial.println("====================================");
  Serial.println("       JAGRUTHI KAAVALU");
  Serial.println("     COMPONENT TESTING MODE");
  Serial.println("====================================");

  // Initial buzzer test
  Serial.println("Testing Buzzer...");

  digitalWrite(BUZZER_PIN, BUZZER_ON);
  delay(500);

  digitalWrite(BUZZER_PIN, BUZZER_OFF);

  Serial.println("Buzzer Test Completed");

  Serial.println("Allowing sensors to stabilize...");
  delay(2000);
}

void loop() {

  // MQ-6 Sensor
  int mq6Value = analogRead(MQ6_PIN);

  // MQ-2 Sensor
  int mq2Value = analogRead(MQ2_PIN);

  // DHT22 Sensor
  float temperature = dht.readTemperature();
  float humidity = dht.readHumidity();

  // IR Sensor
  int irValue = digitalRead(IR_PIN);

  Serial.println("------------------------------------");

  // MQ-6 Output
  Serial.print("MQ-6 ADC Value   : ");
  Serial.println(mq6Value);

  // MQ-2 Output
  Serial.print("MQ-2 ADC Value   : ");
  Serial.println(mq2Value);

  // DHT22 Output
  if (isnan(temperature) || isnan(humidity)) {
    Serial.println("DHT22            : READ FAILED");
  } else {
    Serial.print("Temperature      : ");
    Serial.print(temperature);
    Serial.println(" C");

    Serial.print("Humidity         : ");
    Serial.print(humidity);
    Serial.println(" %");
  }

  // IR Sensor and Buzzer Testing
  Serial.print("IR Sensor        : ");

  if (irValue == LOW) {
    Serial.println("OBJECT DETECTED");

    digitalWrite(BUZZER_PIN, BUZZER_ON);
    Serial.println("Buzzer           : ON");
  } else {
    Serial.println("NO OBJECT DETECTED");

    digitalWrite(BUZZER_PIN, BUZZER_OFF);
    Serial.println("Buzzer           : OFF");
  }

  Serial.println("------------------------------------");
  Serial.println();

  delay(2500);
}