# Emergency practice methodology (Phase 5)

| | |
|---|---|
| Code | `src/lib/domain/practice.ts` (fixtures and answers), `src/components/practice/PracticeGuide.tsx`, `src/app/app/practice/page.tsx` |
| Messages | `p5.practice.*` in `src/messages/{en,kn,hi}.json` |
| Tests | `tests/unit/phase5-domain.test.ts`, `tests/e2e/phase5.spec.ts` |

## Purpose

People rarely face a gas emergency, so the first time they see the emergency screen should not be during a
real one. Practice lets a household member rehearse reading the screens and choosing the safe action, with
nothing real involved. It is a learning aid. It is not an assessment, and the project makes no claim that
it improves real-world outcomes: that has not been studied.

## Design principles

1. **Fictional and labelled.** Each scenario renders a "Simulated screen" from a fixture:
   - it has a dashed border and a label;
   - fictional family names appear only where the scenario needs them;
   - a permanent banner on the page says "Practice mode: nothing here is real. No device, notification
     or phone call is used."
2. **No side effects.** Guided scenarios read no household data and create no alert, command, notification
   or call. The call button is disabled and is not a link. The only stored effect is the person's own
   completion row (`tutorial_progress`, key `practice.<scenario>`).
3. **Explain, don't score.** Each scenario has three steps: situation, decide and learn.
   - Every answer gets an explanation.
   - "Next" is enabled only once the safest answer has been chosen, so everyone finishes having seen it.
   - There is no score, timer, ranking or "pass/fail".
4. **Real incidents first.** If a genuine possible leak is recorded while someone is practising, practice
   is replaced immediately by "A real alert is active. Practice is paused: follow the real emergency screen."
5. **Authoritative content only.** The safe actions repeat the Help page's guidance, summarised from the
   Ministry of Petroleum and Natural Gas and the public-sector oil companies' consumer safety material,
   including the 1906 helpline. No new medical or gas-handling instruction is introduced.
6. **Same three languages.** English, Kannada and Hindi. Safety-critical Kannada and Hindi text is flagged
   for review by a native speaker. That review has **not** taken place.

## Scenarios

| Id | Situation shown | What the closing lesson says (English text) |
|---|---|---|
| `disconnected` | Device offline, last contact 42 min ago | "No connection does not prove there is no gas problem. Stale readings are shown with their age; never treat them as current." |
| `sensor_warning` | Device online, sensor problem | "\"Seen\" records that you saw the alert. It does not fix or resolve anything." |
| `urgent` | Possible leak, shut-off waiting for the device | "Leave first. A shut-off request is only a request, and the app is a supplement, not a safety system." |
| `push_unavailable` | Notifications blocked on this phone | "In-app alerts work without push. Push permission is set per browser and can be blocked by the phone." |
| `shutoff_failed` | Possible leak, request expired, device offline | "Failed, expired or unconfirmed requests mean the gas may still be on." |
| `family` | Possible leak; fictional family responses | "Family responses are optional and self-reported. They never replace evacuation or calling for help." |

## Relation to the virtual-device missions

Virtual-device missions (from Phase 1, still on the Practice page) run a simulated incident through the
real pipeline:
- an alert on a virtual device;
- the emergency screen in practice colours;
- a simulated valve.

They are recorded as practice (`is_simulation = true`). They are never pushed, and a database trigger
prevents a simulation alert on a physical device.

## What is recorded and reported

- **Per person:** which scenarios are completed. This is shown on Practice and Home ("Household readiness").
- **Household administrator:** the number of members who completed at least one scenario. Counts only.
- **System administrator:** platform totals of people who practised and of completions, with values from
  1 to 4 hidden.
- Nothing about which answers someone chose is stored.
