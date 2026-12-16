# JAGRUTHI KAAVALU

## Smart LPG Leakage Detection and Automatic Isolation System

### SDG 9: Industry, Innovation and Infrastructure

---

## 1. Project Overview

JAGRUTHI KAAVALU is a smart LPG safety system designed for homes and kitchens.

A normal gas detector mainly detects gas and gives an alarm. JAGRUTHI KAAVALU is designed to do more.

The system can:

- Detect possible LPG leakage
- Check the surrounding environment
- Reduce false alarms caused by cooking conditions
- Check whether a person is present in the kitchen
- Give a 60 second warning before automatic shutoff when the kitchen is occupied
- Allow the user to cancel the warning using a physical button
- Automatically close the gas pipe when required
- Send alerts to a mobile application
- Continue basic safety actions even when Wi Fi is not working
- Use a normally closed valve so the gas path closes when the valve loses power

The main idea is simple:

> **Do not only detect the gas leak. Detect it, understand the situation, warn the user, and physically stop the gas when required.**

---

# 2. The Real World Problems

JAGRUTHI KAAVALU is designed around three common problems.

## 2.1 Problem 1: The Empty Home

### What can happen?

Imagine that a gas pipe develops a leak while everyone is away at work, college or outside the house.

A normal gas alarm may detect the leak and start beeping.

But nobody is there to hear the alarm or turn off the cylinder.

The gas can continue leaking.

### Our solution

JAGRUTHI KAAVALU uses a 12V Solenoid Valve connected to the gas pipe.

When the system detects a gas leak and knows that the kitchen has been empty for 15 minutes:

1. The ESP32 checks the sensor readings.
2. The PIR sensor confirms that nobody has been detected recently.
3. The ESP32 activates the relay.
4. The relay controls the 12V Solenoid Valve.
5. The valve closes the gas path.
6. The system sends an alert to the mobile application.

The important difference is:

**A normal alarm tells you about the problem. JAGRUTHI KAAVALU is designed to also stop the gas flow.**

---

## 2.2 Problem 2: False Alarms During Cooking

### What can happen?

Cooking can change the conditions inside a kitchen.

For example:

- Boiling water creates steam.
- Cooking can increase temperature.
- Humidity can increase.
- Different cooking activities can change the air around the sensors.

Some simple gas detectors may give unnecessary alarms in such situations.

If a device keeps giving false alarms, people may stop trusting it or unplug it.

This is called alarm fatigue.

### Our solution

JAGRUTHI KAAVALU uses a Multimodal Sensor Array.

Multimodal simply means that the system uses more than one type of sensor.

The system uses:

- MQ 6 for combustible gas detection
- SGP40 for VOC related air quality information
- DHT 22 for temperature and humidity
- PIR for human movement

The system can compare these readings before deciding what to do.

For example:

### Possible Cooking Condition

The system may see:

- Higher temperature
- Higher humidity
- Steam related changes
- No strong combustible gas signal

The system can treat this as a possible cooking condition instead of immediately closing the gas valve.

### Possible LPG Leak

The system may see:

- A rise in combustible gas reading
- A change in VOC related readings
- Sensor readings that do not match normal cooking conditions

The system can treat this as a possible LPG leak.

The main idea is:

**Use several sensor readings together instead of depending on one sensor.**

---

## 2.3 Problem 3: Alarm Fatigue and the Standing Still Problem

### What can happen?

Imagine that someone is cooking and standing in almost the same place for a long time.

A gas condition is detected.

If the system immediately closes the gas supply every time, it may interrupt cooking and frustrate the user.

### Our solution

JAGRUTHI KAAVALU uses:

- PIR motion sensor
- 60 second warning timer
- Physical Snooze button
- Mobile application

When the kitchen is occupied and a possible gas leak is detected:

1. The buzzer starts.
2. A 60 second warning begins.
3. The mobile application shows a warning.
4. The user can respond through the application.
5. The user can also press the physical button.
6. If there is no valid response, the valve closes.

The 60 second warning gives the user time to respond.

---

# 3. System Architecture

## 3.1 Overall Architecture

```text
                         KITCHEN ENVIRONMENT
                    Gas / Steam / Heat / Motion
                                |
                                v
              +-----------------------------------+
              |      MULTIMODAL SENSOR ARRAY      |
              |                                   |
              |  MQ 6   - Combustible Gas        |
              |  SGP40  - VOC / Air Quality      |
              |  DHT 22 - Temperature / Humidity |
              |  PIR    - Human Movement         |
              +----------------+------------------+
                               |
                               v
              +-----------------------------------+
              |          ESP32 EDGE BRAIN         |
              |                                   |
              |  Sensor Reading                   |
              |  Decision Logic                   |
              |  Empty Room Check                 |
              |  60 Second Warning                |
              |  Manual Override                  |
              |  Local Safety Control             |
              +---------------+-------------------+
                              |
                  +-----------+-----------+
                  |                       |
                  v                       v
          LOCAL SAFETY ACTION       WIRELESS ALERT
                  |                       |
                  v                       v
            +-----------+             +---------+
            | 5V Relay  |             |  Wi Fi |
            +-----+-----+             +----+----+
                  |                        |
                  v                        v
            +-----------+             +---------+
            | 12V       |             | Mobile  |
            | Solenoid  |             | App     |
            | Valve     |             | Alert   |
            +-----------+             +---------+
                  |
                  v
              GAS PIPE
```

---

## 3.2 Part A: Wall Mounted Smart Hub

Part A is the main electronic unit.

It contains:

- ESP32
- MQ 6 gas sensor
- SGP40 sensor
- DHT 22 sensor
- PIR sensor
- Buzzer
- Push button
- Relay module
- Wires and supporting electronics

The Smart Hub collects sensor readings and makes the safety decision.

It can be mounted on a suitable wall location in the kitchen.

---

## 3.3 Part B: Gas Valve

Part B is the 12V Solenoid Gas Valve.

The valve is connected to the gas pipe.

Its job is to physically stop the gas flow when the system decides that the gas supply must be closed.

The control path is:

```text
ESP32
  |
  v
5V Relay
  |
  v
12V Solenoid Valve
  |
  v
Gas Pipe
```

The ESP32 controls the relay.

The relay acts as an electrical switch for the valve.

---

# 4. How the System Works

The system follows a simple sequence.

```text
Sensors collect information
          |
          v
ESP32 checks the readings
          |
          v
Is there a possible gas leak?
       /          \
     No            Yes
     |              |
     v              v
Continue       Check the kitchen
                    |
                    v
              Is anyone present?
                 /        \
               No          Yes
               |            |
               v            v
        Close valve      Start warning
        immediately      for 60 seconds
                              |
                              v
                       User responds?
                         /        \
                       Yes         No
                       |            |
                       v            v
                  Cancel or      Close valve
                  reset warning
```

---

# 5. Smart Safety Rules

## Rule 1: 15 Minute Empty Room Rule

The PIR sensor detects human movement.

If the system does not detect movement for 15 minutes, the kitchen is considered empty.

If a gas leak condition is detected after that:

1. The ESP32 detects the gas condition.
2. The system checks the PIR status.
3. The kitchen is marked as empty.
4. The relay is activated.
5. The 12V Solenoid Valve closes.
6. The local alarm is activated.
7. The mobile application receives an alert.

### Simple meaning

**If nobody is there to respond, the system takes the safety action automatically.**

---

## Rule 2: 60 Second Warning

If a possible gas leak is detected while the kitchen is occupied:

1. The buzzer starts.
2. A 60 second timer starts.
3. The mobile application displays a warning.
4. The user can choose an action.
5. The user can also use the physical button.

Example mobile message:

```text
Gas detected.

Shut off?

[ YES ]       [ IGNORE ]
```

If there is no valid response before the timer ends, the valve closes.

---

## Rule 3: Manual Override

A physical push button is provided on the wall mounted Smart Hub.

If the user is safely cooking and the warning starts, the user can press the button.

The button can:

- Silence the alarm
- Cancel the current warning
- Reset the timer
- Allow the user to continue cooking

This is useful because the user does not always need to open the mobile application.

---

# 6. Fail Safe and Edge Cases

A safety system should continue to provide protection even when something goes wrong.

## 6.1 Wi Fi Goes Down

### Problem

The home Wi Fi connection may stop working.

### Solution

The main safety logic runs locally on the ESP32.

The following functions do not depend on Wi Fi:

- Gas sensing
- Sensor checking
- PIR checking
- 60 second timer
- Relay control
- Valve shutoff
- Local buzzer

Wi Fi is mainly used for sending information and alerts to the mobile application.

### Simple meaning

**Even without internet, the local safety system can still close the valve.**

---

## 6.2 Complete Power Failure

### Problem

The house may lose electricity.

### Solution

The proposed 12V Solenoid Valve is Normally Closed.

Normally Closed means:

**When power is removed, the valve returns to the closed position.**

The valve uses its internal mechanism to close the gas path when power is completely lost.

This gives the system an additional physical safety layer.

### Important note

The exact valve model must be selected and tested carefully for the intended LPG application. The final product must use a valve that is approved and suitable for the actual gas system.

---

## 6.3 Broken DHT 22 Sensor

### Problem

A sensor wire may become loose or the DHT 22 may stop sending valid readings.

### Solution

The ESP32 checks whether valid DHT 22 readings are being received.

If the DHT 22 fails:

1. The system detects the sensor problem.
2. A maintenance alert is sent to the mobile application.
3. The system does not simply stop working.
4. The system can use the available gas sensing information in a fallback mode.

### Simple meaning

**One broken sensor should not make the complete safety system useless.**

---

# 7. Components and Cost

The following table assumes that all components are purchased fresh for the prototype.

| Component | Simple Purpose | Cost in INR |
|---|---|---:|
| ESP32 Dev Board | Wi Fi brain and main controller | ₹450 |
| SGP40 Module | Detects VOC and air quality changes | ₹650 |
| MQ 6 Gas Sensor | Detects combustible LPG related gas | ₹120 |
| DHT 22 Sensor | Checks temperature and humidity | ₹200 |
| PIR Sensor HC SR501 | Detects human movement | ₹80 |
| 12V Solenoid Gas Valve | Physically closes the gas pipe | ₹750 |
| 5V Relay Module | Electrical switch for the valve | ₹80 |
| Active Buzzer and Push Button | Alarm and manual Snooze control | ₹40 |
| 12V Power Adapter | Powers the valve | ₹150 |
| Plastic Enclosure and Wires | Holds and connects the system | ₹150 |
| **Total Prototype Cost** | **Complete prototype** | **₹2,670** |

---

## 7.1 Prototype Cost

The estimated prototype cost is:

**Approximately ₹2,670**

This includes all the components listed above.

The prototype demonstrates:

- Gas detection
- Environmental sensing
- Sensor combination
- Human movement detection
- Local decision making
- Automatic valve control
- Mobile alerts
- Manual override
- Fail safe operation

---

## 7.2 Possible Mass Production Cost

When the system is produced in large quantities, the component cost can decrease.

A project target for mass production is:

**Approximately ₹900 per unit**

A possible commercial selling price is:

**₹2,499 per unit**

The actual commercial cost and selling price would depend on:

- Bulk component prices
- PCB design
- Manufacturing
- Safety testing
- Certification
- Packaging
- Software
- Warranty
- Distribution
- Taxes
- Customer support

Therefore, ₹900 should be treated as a target manufacturing estimate, not a guaranteed final cost.

---

# 8. Research Papers, Research Gap and Novelty

The project uses ideas from research in:

- LPG leak detection
- IoT gas monitoring
- Indoor air quality sensing
- VOC sensing
- Sensor combination
- Smart home safety
- ESP32 based monitoring

The following research directions support the main technical ideas of the project.

| Research Idea | Link | Idea Taken | Gap in Existing Approach | Our Novelty |
|---|---|---|---|---|
| Combining gas sensors with DHT sensors to understand the environment | https://scholar.google.com/scholar?q=Real-time+LPG+leakage+monitoring+system+using+IoT+and+DHT | Gas sensing can be combined with temperature and humidity information | The system mainly monitors and reports the gas condition | We add a mechanical Solenoid Valve for physical gas isolation |
| SGP40 MEMS sensor for VOC and odor related sensing | https://scholar.google.com/scholar?q=Detection+of+VOCs+in+Indoor+Air+Quality+using+SGP40+MEMS | SGP40 provides VOC and indoor air quality information with low power sensing | General air quality sensing does not directly confirm an LPG leak | We combine SGP40 with MQ 6 to check VOC related changes and combustible gas together |
| Smart home gas leakage detection using ESP32 and mobile alerts | https://scholar.google.com/scholar?q=Smart+Home+Gas+Leakage+Detection+IoT+override+ESP32 | ESP32 can detect gas conditions and send alerts to a mobile application | Repeated alarms can cause user frustration and alarm fatigue | We add PIR based occupancy detection and a physical 60 second override mechanism |

---

# 9. Research Gap

Many existing gas monitoring systems mainly focus on:

- Detecting gas
- Showing sensor readings
- Sending an alert
- Making a sound

JAGRUTHI KAAVALU focuses on what happens after detection.

The system adds three main ideas.

## 9.1 Sensor Combination

The system uses different types of sensor information together.

These include:

- Combustible gas
- VOC related air quality
- Temperature
- Humidity
- Human movement

This helps the system understand the situation better than a single sensor alone.

---

## 9.2 Human Aware Safety Logic

The system checks whether someone is present in the kitchen.

If the kitchen is empty for 15 minutes, the system can take faster action.

If someone is present, the system gives a 60 second warning first.

This makes the system more user aware.

---

## 9.3 Physical Gas Isolation

The system does not stop after detecting a leak.

It can physically close the gas pipe using the Solenoid Valve.

This is the main difference between:

**Detection only**

and

**Detection plus physical isolation**

---

# 10. Main Innovation of JAGRUTHI KAAVALU

The complete idea can be represented as:

```text
SENSE
  |
  v
CHECK MULTIPLE SENSORS
  |
  v
UNDERSTAND THE CONDITION
  |
  v
CHECK HUMAN PRESENCE
  |
  v
WARN THE USER
  |
  v
WAIT FOR RESPONSE
  |
  v
NO RESPONSE
  |
  v
CLOSE GAS VALVE
  |
  v
SEND ALERT
```

The system therefore follows:

**Sense → Understand → Warn → Protect**

---

# 11. Commercial Patent Strategy

A basic gas detector is already a known product.

Therefore, the possible patent value would be in the specific combination of technologies and the way the system makes its safety decisions.

The proposed system combines:

- VOC sensing
- Combustible gas sensing
- Temperature sensing
- Humidity sensing
- Human movement detection
- Edge processing
- Cooking condition checking
- User override
- Physical button control
- Mobile application control
- Automatic gas isolation
- Normally closed mechanical valve

The exact patentability of the system would need to be checked using a proper prior art search and professional patent advice.

---

# 12. Proposed Utility Patent Claim

> A fail-safe residential LPG isolation system comprising a multimodal sensor array (VOC, combustible gas, thermodynamic, and infrared motion sensors) processed via edge-computing to filter cooking-induced false alarms. The system integrates a dynamic user-override mechanism via a localized physical switch and mobile interface, coupled to an autonomous normally-closed mechanical solenoid valve to guarantee physical gas isolation in the absence of user intervention.

---

# 13. Simple Explanation of the Patent Claim

In simple words, the proposed invention is:

**A smart LPG safety system that uses multiple sensors, checks the surrounding conditions, checks whether a person is present, gives the user a chance to respond, and automatically closes the gas pipe when required.**

The important part is not only gas detection.

The important part is the complete process:

**Detect → Understand → Warn → Respond → Isolate**

---

# 14. SDG 9 Connection

SDG 9 stands for:

**Industry, Innovation and Infrastructure**

JAGRUTHI KAAVALU connects with SDG 9 in three main ways.

## 14.1 Industry

The project combines different engineering technologies into one possible product.

These include:

- Sensors
- Embedded systems
- Wireless communication
- Software
- Mechanical valve control
- Mobile application

The system can potentially be developed into a home safety product.

---

## 14.2 Innovation

The project combines several ideas:

- Multimodal sensing
- Sensor combination
- ESP32 edge processing
- Human presence detection
- Local decision making
- Mobile alerts
- Automatic physical gas isolation
- Manual user override

The main innovation is the combination of detection and physical isolation.

---

## 14.3 Infrastructure

LPG supply is part of everyday residential infrastructure.

JAGRUTHI KAAVALU adds an automatic safety layer to the gas supply system.

It is designed to detect a dangerous condition and physically stop the gas flow when required.

---

# 15. Complete System in Simple Words

JAGRUTHI KAAVALU works like this:

### Step 1: Sense

The sensors continuously observe the kitchen.

### Step 2: Check

The ESP32 reads the sensor values.

### Step 3: Understand

The system compares the sensor information to understand whether the condition may be normal cooking or a possible LPG leak.

### Step 4: Check Presence

The PIR sensor checks whether someone is in the kitchen.

### Step 5: Warn

If the kitchen is occupied, the system gives a 60 second warning.

### Step 6: User Response

The user can respond through the mobile application or physical button.

### Step 7: Isolate

If the system does not receive the required response, the Solenoid Valve closes the gas pipe.

### Step 8: Alert

The mobile application receives the safety information.

---

# 16. Normal Gas Alarm vs JAGRUTHI KAAVALU

| Feature | Normal Gas Alarm | JAGRUTHI KAAVALU |
|---|---|---|
| Detects gas | Yes | Yes |
| Gives sound alarm | Yes | Yes |
| Uses multiple sensor types | Usually limited | Yes |
| Checks temperature and humidity | Not always | Yes |
| Checks human movement | Usually no | Yes |
| Mobile alert | Depends on product | Yes |
| Local safety logic | Limited | Yes |
| 60 second warning | Usually no | Yes |
| Physical user override | Usually no | Yes |
| Automatic gas isolation | Usually no | Yes |
| Works without Wi Fi for local safety | Product dependent | Designed to do so |
| Normally closed valve | Usually no | Yes |

---

# 17. Final Project Summary

## Project Name

**JAGRUTHI KAAVALU**

## Kannada Name

**ಜಾಗೃತಿ ಕಾವಲು**

## Meaning

**Awareness and Guarding**

## Project Type

Smart LPG safety and automatic gas isolation system

## Main Controller

ESP32

## Main Sensors

- MQ 6
- SGP40
- DHT 22
- PIR HC SR501

## Main Safety Device

12V Normally Closed Solenoid Gas Valve

## Main User Controls

- Mobile application
- Physical Push Button

## Main Safety Logic

- 15 minute empty room rule
- 60 second warning
- Manual override
- Automatic valve closure
- Local operation during Wi Fi failure
- Fail safe valve behavior during power loss
- Sensor failure alert

## Prototype Cost

**Approximately ₹2,670**

## Possible Mass Production Target

**Approximately ₹900 per unit**

## Possible Commercial Selling Price

**₹2,499**

---

# 18. One Line Explanation for Presentation

> **JAGRUTHI KAAVALU is a smart LPG safety system that uses multiple sensors and local decision making to detect possible gas leaks, reduce false alarms, warn the user, and automatically isolate the gas supply when required.**

---

# 19. Final Concept

A normal gas detector mainly says:

**There is gas.**

JAGRUTHI KAAVALU is designed to go further:

```text
DETECT
  |
  v
CHECK
  |
  v
UNDERSTAND
  |
  v
WARN
  |
  v
WAIT
  |
  v
PROTECT
```

The goal is simple:

**Detect the danger early, avoid unnecessary alarms, give the user a chance to respond, and stop the gas when necessary.**

---

# JAGRUTHI KAAVALU

## Smart LPG Leakage Detection and Automatic Isolation System

### Sense. Understand. Warn. Protect.
