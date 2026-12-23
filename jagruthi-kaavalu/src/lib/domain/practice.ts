/** Guided emergency-practice scenarios (Phase 5). Entirely client-side and fictional:
 *  - no API call is made while a scenario runs except, at the end, recording the person's own completion
 *    (tutorial_progress 'practice.<id>');
 *  - no device command, alert, notification or telephone call can be produced: the screens are rendered
 *    from the fixtures below, and call buttons inside practice are inert;
 *  - feedback explains choices; there are no points, timers or rewards for speed.
 *  Text lives in messages p5.pr.<id>.*; option correctness is defined here and unit-tested. */
import type { HeroState } from "./household-status";
import type { CommandStage } from "./command";

export type PracticeFixture = {
  hero: HeroState;
  deviceOnline: boolean;
  lastSeenMin: number | null;
  command?: CommandStage;
  family?: { name: string; status: "none" | "acknowledged" | "outside" | "needs_assistance" }[];
  pushHere?: "on" | "off" | "denied";
};
export type PracticeOption = { key: "a" | "b" | "c"; best: boolean };
export type PracticeScenario = { id: "disconnected" | "sensor_warning" | "urgent" | "push_unavailable" | "shutoff_failed" | "family"; fixture: PracticeFixture; options: PracticeOption[] };

export const PRACTICE: PracticeScenario[] = [
  { id: "disconnected", fixture: { hero: "offline", deviceOnline: false, lastSeenMin: 42 },
    options: [{ key: "a", best: false }, { key: "b", best: true }, { key: "c", best: false }] },
  { id: "sensor_warning", fixture: { hero: "sensor_fault", deviceOnline: true, lastSeenMin: 0 },
    options: [{ key: "a", best: true }, { key: "b", best: false }, { key: "c", best: false }] },
  { id: "urgent", fixture: { hero: "possible_leak", deviceOnline: true, lastSeenMin: 0, command: "waiting_device" },
    options: [{ key: "a", best: false }, { key: "b", best: false }, { key: "c", best: true }] },
  { id: "push_unavailable", fixture: { hero: "no_warning", deviceOnline: true, lastSeenMin: 0, pushHere: "denied" },
    options: [{ key: "a", best: false }, { key: "b", best: true }, { key: "c", best: false }] },
  { id: "shutoff_failed", fixture: { hero: "possible_leak", deviceOnline: false, lastSeenMin: 3, command: "expired" },
    options: [{ key: "a", best: true }, { key: "b", best: false }, { key: "c", best: false }] },
  { id: "family", fixture: { hero: "possible_leak", deviceOnline: true, lastSeenMin: 0, command: "device_reported",
      family: [{ name: "Asha", status: "outside" }, { name: "Ravi", status: "acknowledged" }, { name: "Meena", status: "none" }] },
    options: [{ key: "a", best: false }, { key: "b", best: true }, { key: "c", best: false }] },
];

export const PRACTICE_STEPS = ["situation", "decide", "learn"] as const;
export type PracticeStep = (typeof PRACTICE_STEPS)[number];
export const practiceTourKey = (id: PracticeScenario["id"]) => `practice.${id}`;
export const practiceById = (id: string) => PRACTICE.find((p) => p.id === id) ?? null;
