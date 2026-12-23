
#define BUZZER_PIN 26

void setup() {
  Serial.begin(115200);

  digitalWrite(BUZZER_PIN, HIGH);
  pinMode(BUZZER_PIN, OUTPUT);

    // Turn ON buzzer
  digitalWrite(BUZZER_PIN, LOW);
  Serial.println("BUZZER ON");
  delay(2000);

}

void loop() {

  // Turn ON buzzer
  digitalWrite(BUZZER_PIN, LOW);
  Serial.println("BUZZER ON");
  delay(2000);

  // Turn OFF buzzer
  digitalWrite(BUZZER_PIN, HIGH);
  Serial.println("BUZZER OFF");
  delay(2000);
}
