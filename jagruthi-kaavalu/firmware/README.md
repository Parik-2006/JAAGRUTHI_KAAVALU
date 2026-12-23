# Firmware

**On the board today: `jk_live_usb/`** (USB serial to the live dashboard, pin map of the working breadboard:
buzzer GPIO26 active LOW). See docs/hardware/LIVE_DASHBOARD_USB_BRIDGE.md. The Wi-Fi sketch below is not flashed.

`jagruthi_kaavalu/` is an Arduino sketch for the ESP32 DevKit V1 with the finalised pin map
(MQ-6 GPIO34, MQ-2 GPIO35, DHT22 GPIO27, IR GPIO14, LEDs R33/G23/B19, buzzer GPIO25,
relay GPIO26, manual button GPIO32).

Build with Arduino IDE 2 or arduino-cli (board `esp32:esp32:esp32`), libraries
"DHT sensor library" (Adafruit) and "ArduinoJson" 7.x. Copy `secrets.example.h` to
`secrets.h` first.

Valve control is simulated (`VALVE_HARDWARE_VALIDATED = false`): GPIO26 stays LOW and the
firmware reports `valve_mode: "simulated"`. The buzzer is disabled in code
(`BUZZER_VALIDATED = false`) until the hardware fault is fixed.

`test/detection_test.cpp` checks that `detection.h` behaves exactly like
`lib/domain/detection.ts`:

    g++ -std=c++17 -I jagruthi_kaavalu test/detection_test.cpp -o /tmp/dt && /tmp/dt

Status: the sketch has not been compiled for the ESP32 in this environment (no ESP32
toolchain available offline) and has not been flashed. See docs/ESP32_INTEGRATION.md.
