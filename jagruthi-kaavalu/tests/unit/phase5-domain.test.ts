import { describe, expect, it } from "vitest";
import { APP_FRESH_MS, classifyApiError, evaluateHousehold, type EvalInput } from "@/lib/domain/household-status";
import { commandStage, isFinalStage, STAGE_STEPS } from "@/lib/domain/command";
import { recommend } from "@/lib/domain/recommendations";
import { alertCategory, classifyPushError, nextRetryAt, pushEndpointAllowed, PUSH_MAX_ATTEMPTS } from "@/lib/domain/push";
import { CHECKLIST, CHECKLIST_KEYS, checklistProgress, checklistTourKey } from "@/lib/domain/preparedness";
import { PRACTICE, PRACTICE_STEPS, practiceById, practiceTourKey } from "@/lib/domain/practice";
import { matchesFilter } from "@/components/household/AlertsView";
import en from "@/messages/en.json";

/* Phase 5 pure logic: status precedence, command lifecycle wording, recommendations, push rules,
 * checklist and practice definitions. No network, no database. */

const NOW = Date.parse("2026-12-07T10:00:00Z");
const device = { kind: "physical" as const, online: true, lastSeenAt: new Date(NOW - 5000).toISOString(), valveReported: "open", valveMode: "physical", valveValidated: true };
function input(over: Partial<NonNullable<EvalInput["server"]>> = {}, app: Partial<EvalInput["app"]> = {}): EvalInput {
  return {
    now: NOW,
    server: { state: "no_warning", isDemonstration: false, device, activeIncidents: [], command: null, simulationRunning: false, ...over },
    app: { connection: "online", lastOkAt: NOW - 1000, ...app },
  };
}
const leak = (isSimulation: boolean, software = false) => ({ id: isSimulation ? "p" : "g", type: "POSSIBLE_LEAK", severity: "critical", isSimulation, software });

describe("household status engine (P5-04)", () => {
  it("shows the server state when everything is current", () => {
    const e = evaluateHousehold(input());
    expect(e).toMatchObject({ hero: "no_warning", monitoring: "active", incident: "none", application: "online", valve: "open", provenance: "physical", dataStale: false, genuineUrgent: false });
  });

  it("a genuine possible leak wins over everything, including an application problem and practice", () => {
    const e = evaluateHousehold(input({ state: "possible_leak", activeIncidents: [leak(true), leak(false)], simulationRunning: true }, { connection: "browser_offline" }));
    expect(e.hero).toBe("possible_leak");
    expect(e.genuineUrgent).toBe(true);
    expect(e.provenance).toBe("physical");          // never labelled practice while a genuine leak is open
    expect(e.monitoring).toBe("unknown_from_here"); // but the phone cannot claim to know current monitoring
  });

  it("an application problem or stale data hides a reassuring server state", () => {
    expect(evaluateHousehold(input({}, { connection: "browser_offline" })).hero).toBe("browser_offline");
    expect(evaluateHousehold(input({}, { connection: "tenant_unavailable" })).hero).toBe("tenant_unavailable");
    const stale = evaluateHousehold(input({}, { lastOkAt: NOW - APP_FRESH_MS - 1 }));
    expect(stale).toMatchObject({ hero: "server_unavailable", dataStale: true, monitoring: "unknown_from_here" });
    expect(evaluateHousehold({ now: NOW, server: null, app: { connection: "online", lastOkAt: null } }).hero).toBe("server_unavailable");
  });

  it("practice leaks are urgent in practice only; a running practice is labelled", () => {
    const p = evaluateHousehold(input({ state: "possible_leak", activeIncidents: [leak(true)], device: { ...device, kind: "virtual" } }));
    expect(p).toMatchObject({ hero: "possible_leak", provenance: "practice", genuineUrgent: false });
    expect(evaluateHousehold(input({ simulationRunning: true })).hero).toBe("practice");
    expect(evaluateHousehold(input({ state: "offline", simulationRunning: true })).hero).toBe("offline");
  });

  it("device tests and demonstration data are labelled", () => {
    expect(evaluateHousehold(input({ state: "possible_leak", activeIncidents: [leak(false, true)] })).provenance).toBe("device_test");
    expect(evaluateHousehold(input({ isDemonstration: true })).provenance).toBe("demonstration");
  });

  it("valve: command outcome first, never 'closed' without a device report, stale when offline", () => {
    expect(evaluateHousehold(input({ command: { status: "QUEUED", isSimulation: false } })).valve).toBe("requested");
    expect(evaluateHousehold(input({ command: { status: "EXECUTED", isSimulation: false } })).valve).toBe("device_reported");
    expect(evaluateHousehold(input({ command: { status: "EXPIRED", isSimulation: false } })).valve).toBe("expired");
    expect(evaluateHousehold(input({ device: { ...device, online: false } })).valve).toBe("stale");
    expect(evaluateHousehold(input({ device: { ...device, valveValidated: false } })).valve).toBe("not_installed");
    expect(evaluateHousehold(input({ device: null, state: "no_device" })).valve).toBe("no_device");
  });

  it("classifies API failures", () => {
    expect(classifyApiError(null, null)).toBe("online");
    expect(classifyApiError("NOT_AUTHENTICATED", 401)).toBe("session_expired");
    expect(classifyApiError("NOT_IN_HOUSEHOLD", 404)).toBe("access_revoked");
    expect(classifyApiError("FORBIDDEN", 403)).toBe("access_revoked");
    expect(classifyApiError("TENANT_NOT_READY", 503)).toBe("tenant_unavailable");
    expect(classifyApiError("NETWORK", 0)).toBe("server_unavailable");
    expect(classifyApiError("INTERNAL", 500)).toBe("server_unavailable");
  });

  it("every hero state has wording in English", () => {
    const states = ["no_device", "unavailable", "offline", "warming_up", "sensor_fault", "no_warning", "possible_leak", "shutoff_requested", "shutoff_executed",
      "isolation_unverified", "practice", "browser_offline", "server_unavailable", "tenant_unavailable", "session_expired", "access_revoked"];
    for (const s of states) expect((en.status as unknown as Record<string, { title: string }>)[s]?.title, s).toBeTruthy();
  });
});

describe("shut-off lifecycle (P5-06)", () => {
  it("maps stored statuses to honest stages", () => {
    expect(commandStage(null)).toBe("idle");
    expect(commandStage("REQUESTED")).toBe("accepted");
    expect(commandStage("AUTHORIZED")).toBe("accepted");
    expect(commandStage("QUEUED")).toBe("waiting_device");
    expect(commandStage("DELIVERED")).toBe("delivered");
    expect(commandStage("EXECUTED")).toBe("device_reported");
    expect(commandStage("ACKNOWLEDGED")).toBe("device_reported");
    expect(commandStage("FAILED")).toBe("failed");
    expect(commandStage("EXPIRED")).toBe("expired");
    expect(commandStage("UNCONFIRMED")).toBe("unconfirmed");
  });
  it("local states: sending, and offline means nothing was sent or queued", () => {
    expect(commandStage(null, { submitting: true })).toBe("submitting");
    expect(commandStage(null, { offlineFailure: true })).toBe("not_sent_offline");
    expect(isFinalStage("not_sent_offline")).toBe(true);
    expect(isFinalStage("waiting_device")).toBe(false);
  });
  it("no stage wording claims the gas is off", () => {
    for (const s of [...STAGE_STEPS, "failed", "expired", "unconfirmed", "not_sent_offline"]) {
      const text = (en.p5.cmd as unknown as Record<string, string>)[s]!;
      expect(text, s).toBeTruthy();
      expect(text.toLowerCase()).not.toMatch(/gas is (off|closed)|valve (is )?closed|safe now/);
    }
  });
});

describe("recommendations (P5-14)", () => {
  const base = { isAdmin: false, push: null, readiness: null, checklist: null, practisedByMe: null };
  it("a genuine urgent incident suppresses routine advice", () => {
    const e = evaluateHousehold(input({ state: "possible_leak", activeIncidents: [leak(false)] }));
    const r = recommend({ ...base, evaluation: e, checklist: { done: 1, total: 8 }, practisedByMe: false,
      push: { serverConfigured: true, browserSupported: true, permission: "default", subscribedHere: false } });
    expect(r[0]!.id).toBe("urgent_incident");
    expect(r.map((x) => x.id)).not.toContain("checklist_incomplete");
    expect(r.map((x) => x.id)).not.toContain("no_practice");
  });
  it("failed shut-off is surfaced; offline phones are told the status may be old", () => {
    const e = evaluateHousehold(input({ command: { status: "EXPIRED", isSimulation: false } }, { connection: "browser_offline" }));
    const ids = recommend({ ...base, evaluation: e }).map((x) => x.id);
    expect(ids).toEqual(expect.arrayContaining(["shutoff_not_completed", "cannot_refresh"]));
  });
  it("routine rules fire from real counts only, bounded and ordered", () => {
    const e = evaluateHousehold(input());
    const r = recommend({ ...base, evaluation: e, isAdmin: true,
      push: { serverConfigured: true, browserSupported: true, permission: "default", subscribedHere: false },
      readiness: { members: 3, membersWithPush: 1, offlineAlerts7d: 4 }, checklist: { done: 2, total: 8 }, practisedByMe: false }, 10);
    const ids = r.map((x) => x.id);
    expect(ids).toEqual(expect.arrayContaining(["browser_notifications_off", "members_without_push", "repeated_interruptions", "checklist_incomplete", "no_practice"]));
    expect(r.find((x) => x.id === "members_without_push")!.values).toMatchObject({ count: 2 });
    expect(recommend({ ...base, evaluation: e, checklist: { done: 2, total: 8 }, practisedByMe: false }, 1).length).toBe(1);
    // nothing to suggest when nothing is known
    expect(recommend({ ...base, evaluation: e })).toEqual([]);
  });
  it("every recommendation has wording", () => {
    const ids = ["urgent_incident", "shutoff_not_completed", "cannot_refresh", "household_db_unavailable", "no_device", "device_offline", "no_valid_readings",
      "sensor_fault", "warming_up", "valve_stale", "push_unconfigured", "browser_notifications_off", "members_without_push", "repeated_interruptions", "checklist_incomplete", "no_practice"];
    for (const id of ids) expect((en.p5.rec as unknown as Record<string, { t: string }>)[id]?.t, id).toBeTruthy();
  });
});

describe("push rules (P5-09)", () => {
  it("allows only https endpoints of known push services (SSRF protection)", () => {
    expect(pushEndpointAllowed("https://fcm.googleapis.com/fcm/send/abc", "")).toBe(true);
    expect(pushEndpointAllowed("https://updates.push.services.mozilla.com/wpush/v2/x", "")).toBe(true);
    expect(pushEndpointAllowed("https://web.push.apple.com/abc", "")).toBe(true);
    expect(pushEndpointAllowed("https://db5p.notify.windows.com/w/?token=x", "")).toBe(true);
    for (const bad of ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://user:pw@fcm.googleapis.com/x",
      "https://evil.example.com/x", "https://fcm.googleapis.com.evil.com/x", "https://127.0.0.1/x", "https://localhost/x", "not a url", "https://notify.windows.com.evil/x"]) {
      expect(pushEndpointAllowed(bad, ""), bad).toBe(false);
    }
    expect(pushEndpointAllowed("https://push.example.org/x", "push.example.org")).toBe(true);
  });
  it("classifies failures and bounds retries", () => {
    expect(classifyPushError(410)).toBe("expired");
    expect(classifyPushError(404)).toBe("expired");
    expect(classifyPushError(429)).toBe("transient");
    expect(classifyPushError(503)).toBe("transient");
    expect(classifyPushError(undefined)).toBe("transient");
    expect(classifyPushError(400)).toBe("permanent");
    expect(PUSH_MAX_ATTEMPTS).toBe(3);
    const t0 = new Date(NOW);
    expect(nextRetryAt(1, t0).getTime() - NOW).toBe(30_000);
    expect(nextRetryAt(2, t0).getTime() - NOW).toBe(120_000);
  });
  it("categorises alert types", () => {
    expect(alertCategory("POSSIBLE_LEAK")).toBe("critical");
    expect(alertCategory("SENSOR_FAULT")).toBe("warning");
    expect(alertCategory("DEVICE_OFFLINE")).toBe("connectivity");
    expect(alertCategory("POWER_FAILURE")).toBe("connectivity");
    expect(alertCategory("DHT_FAILURE")).toBe("info");
  });
});

describe("preparedness checklist and practice (P5-15, P5-16)", () => {
  it("checklist: 8 items with links and wording; progress counts only known keys", () => {
    expect(CHECKLIST_KEYS.length).toBe(8);
    for (const c of CHECKLIST) {
      expect(c.href).toMatch(/^\/app\//);
      expect((en.p5.help.checklist as unknown as Record<string, { t: string }>)[c.key]?.t).toBeTruthy();
      expect(checklistTourKey(c.key)).toMatch(/^[a-z0-9_.-]{1,64}$/);
    }
    expect(checklistProgress(["checklist.contacts", "checklist.practice", "checklist.unknown", "practice.urgent"])).toMatchObject({ done: 2, total: 8 });
  });
  it("practice: six scenarios, each with exactly one best answer and full wording", () => {
    expect(PRACTICE.map((p) => p.id)).toEqual(["disconnected", "sensor_warning", "urgent", "push_unavailable", "shutoff_failed", "family"]);
    expect(PRACTICE_STEPS).toEqual(["situation", "decide", "learn"]);
    for (const p of PRACTICE) {
      expect(p.options.filter((o) => o.best).length, p.id).toBe(1);
      const sc = (en.p5.practice.sc as unknown as Record<string, Record<string, string>>)[p.id]!;
      for (const k of ["title", "intro", "situation", "question", "a", "b", "c", "fa", "fb", "fc", "learn"]) expect(sc[k], `${p.id}.${k}`).toBeTruthy();
      expect(practiceTourKey(p.id)).toMatch(/^[a-z0-9_.-]{1,64}$/);
      expect(practiceById(p.id)).toBe(p);
    }
    expect(practiceById("nope")).toBeNull();
  });
});

describe("alert centre filters (P5-10)", () => {
  const a = (type: string, severity: string, status: string, isSimulation = false) => ({ type, severity, status, isSimulation });
  it("practice items appear only under All and Practice", () => {
    const p = a("POSSIBLE_LEAK", "critical", "active", true);
    expect(matchesFilter(p, "all")).toBe(true);
    expect(matchesFilter(p, "practice")).toBe(true);
    for (const f of ["urgent", "warnings", "device", "resolved"] as const) expect(matchesFilter(p, f)).toBe(false);
  });
  it("urgent, warnings, device and resolved", () => {
    expect(matchesFilter(a("POSSIBLE_LEAK", "critical", "active"), "urgent")).toBe(true);
    expect(matchesFilter(a("POSSIBLE_LEAK", "critical", "resolved"), "urgent")).toBe(false);
    expect(matchesFilter(a("POSSIBLE_LEAK", "critical", "resolved"), "resolved")).toBe(true);
    expect(matchesFilter(a("SENSOR_FAULT", "warning", "active"), "warnings")).toBe(true);
    expect(matchesFilter(a("DEVICE_OFFLINE", "warning", "active"), "warnings")).toBe(false);
    expect(matchesFilter(a("DEVICE_OFFLINE", "warning", "active"), "device")).toBe(true);
  });
});
