
#define PIR_PIN 27

void setup() {
  Serial.begin(115200);

  pinMode(PIR_PIN, INPUT_PULLDOWN);

  Serial.println("JAGRUTHI KAAVALU");
  Serial.println("PIR MOTION SENSOR TEST");
  Serial.println("Allow sensor to stabilize...");
}

void loop() {

  int motionState = digitalRead(PIR_PIN);

  if (motionState == HIGH) {
    Serial.println("MOTION DETECTED");
  }
  else {
    Serial.println("NO MOTION");
  }

  delay(1000);
}
