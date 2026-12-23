# Prototype safety limitations

Jagruthi Kaavalu is an **academic prototype**. It is not a certified gas safety device, and it must not
be relied on to protect anyone. This page lists what the system cannot do, so that the app's wording, the
documentation and any demonstration stay honest. The app's Help page shows a short version ("What this
prototype can and cannot do").

## What the hardware and software cannot establish

| Limitation | Consequence | How the app reflects it |
|---|---|---|
| MQ-6 and MQ-2 are low-cost metal-oxide sensors. They are not calibrated to a reference gas in this project and drift with temperature, humidity and age. | No concentration (ppm or % LEL) is ever computed or shown. A reading is "valid" or "invalid", not a measurement. | Home shows the time of the last *valid* reading, never a number. Alerts say "possible" gas leak. |
| Sensors need warm-up time and can fail. | A device can be in contact while its gas sensors give unusable readings. | Separate "last device contact" and "last valid gas reading"; "Warming up" and "Sensor problem" states. |
| There is no valve position sensor. | A device report that it closed the valve does not prove the gas is physically off. | "The device reported that it carried out the request", followed by "There is no valve position sensor… Close the cylinder regulator by hand only if it is safe." The word "verified" is never used. |
| The physical valve actuator is not validated for gas service in this project (`valve_hardware_validated = false` by default). | On a physical device without a validated valve, a request is recorded but cannot close a real valve. | "This prototype has no installed valve control…" note under the shut-off button. |
| Virtual devices and the simulated valve control nothing real. | Practice and virtual missions demonstrate the flow only. | "This device operates its valve in simulation only. No real gas supply is controlled." Practice is labelled everywhere. |
| Connectivity: Wi-Fi, the server and the phone can each fail. | No status can be known while the phone is offline. A device that stops reporting is not "safe". | Headline states for each connection failure. The offline guide shows safety steps and numbers only, never device status. |
| Web Push depends on browser and operating-system services. | Notifications can be delayed or hidden (silent mode, Do Not Disturb, Focus, battery saver). | "Notifications are best-effort", and "sent" means accepted by the push service. |
| A single household device covers one location. | A leak elsewhere in the home may not be detected. | Help: the app "cannot see your kitchen"; the device reports only what it senses. |

## Rules that Phase 5 kept

- **No remote reopening.** No endpoint, database function or button can reopen gas or reverse a shut-off.
  Restoring supply is a manual, on-site action.
- **No change to physical actuation logic** in Phase 5. Firmware and command execution are unchanged;
  only how the app *explains* command outcomes changed.
- **No automatic calls.** Emergency numbers are ordinary `tel:` links that a person taps. Automated tests
  intercept `tel:` and never follow it.
- **No gas releases.** Never release LPG or any other combustible gas to test or demonstrate the system.
  Use virtual devices and practice scenarios.

## Physical hardware testing (not performed in Phase 5)

Any test with the ESP32 prototype needs separate authorisation and supervision. This includes driving a
relay or valve, which must only ever be done on a bench with no gas connected. Phase 5 verification used
only:
- virtual devices;
- synthetic database fixtures;
- the firmware's detection-parity test (`npm run test:fw`), which runs the detection logic on a computer
  and touches no hardware.
