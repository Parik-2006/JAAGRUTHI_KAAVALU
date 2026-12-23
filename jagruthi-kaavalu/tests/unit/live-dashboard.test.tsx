// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import hi from "@/messages/hi.json";
import kn from "@/messages/kn.json";
import { LiveDashboard } from "@/components/household/LiveDashboard";

vi.mock("next/link", () => ({ default: ({ href, children, ...p }: { href: string; children: unknown }) => createElement("a", { href, ...p }, children as never) }));

beforeAll(() => {
  // recharts' ResponsiveContainer needs ResizeObserver
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function snapshot(ageMs: number, over: Record<string, unknown> = {}) {
  const now = Date.now();
  const at = new Date(now - ageMs).toISOString();
  const reading = {
    id: 41, sampledAt: at, receivedAt: at, mq6: 312, mq2: 731, t: 27.5, h: 58, ir: true,
    mq6Baseline: 300, mq2Baseline: 700, mq6Threshold: 400, mq2Threshold: 910,
    red: false, green: true, blue: true, blueMode: "blinking", buzzer: false, highCount: 0, highRequired: 3, baselineReady: true,
    status: "BELOW_TEST_THRESHOLDS", mq6Valid: true, mq2Valid: true, dhtValid: true, firmware: "jk-usb-1.0.0", simulated: false, warmingUp: false, ...over,
  };
  return {
    serverTime: new Date(now).toISOString(),
    device: { id: "d1", name: "Kitchen sensor", serial: "JK-ESP32DEMO", kind: "physical", lastSeenAt: at, firmware: "jk-usb-1.0.0", sampleIntervalMs: 2500, bootId: "usb-ab12cd34", uptimeS: 125 },
    virtualOnly: null, latest: reading, readings: [reading], more: false,
    lastValidGas: { at, mq6: 312, mq2: 731 }, lastValidEnv: { at, t: 27.5, h: 58 },
  };
}

async function show(locale: "en" | "hi" | "kn", messages: object, data: unknown) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, data }), { status: 200 })));
  const onError = vi.fn();
  await act(async () => {
    render(createElement(NextIntlClientProvider, { locale, messages, timeZone: "Asia/Kolkata", onError } as never, createElement(LiveDashboard, { isAdmin: true })));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return onError;
}

describe("live hardware dashboard", () => {
  it("shows reported readings and LED states of a connected device", async () => {
    const onError = await show("en", en, snapshot(1000));
    expect(screen.getByText("Kitchen sensor")).toBeTruthy();
    expect(screen.getByText("Connected")).toBeTruthy();
    expect(screen.getByText("BLINKING")).toBeTruthy();                       // blue LED as reported
    expect(screen.getAllByText("Below test thresholds", { selector: "dd" }).length).toBe(2);   // overview + diagnostics
    expect(screen.getAllByText("Unavailable").length).toBeGreaterThan(0);    // flame / fire
    expect(document.querySelector('.led-blue[data-state="blinking"]')).toBeTruthy();
    expect(screen.queryByText("Monitoring unavailable")).toBeNull();
    expect(onError).not.toHaveBeenCalled();                                  // no missing translation keys
  });

  it("marks a silent device as unavailable and its indicators as unknown", async () => {
    await show("en", en, snapshot(60_000));
    expect(screen.getByText("Monitoring unavailable")).toBeTruthy();
    expect(screen.getByText("Disconnected")).toBeTruthy();
    expect(document.querySelectorAll('.led[data-state="unknown"]').length).toBe(3);
  });

  it("puts a firmware gas alarm first, above everything else", async () => {
    await show("en", en, snapshot(1000, { red: true, buzzer: true, highCount: 3, status: "GAS_SENSOR_WARNING", mq6: 950 }));
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Gas alarm reported");
    expect(screen.queryByText("Possible cooking activity", { selector: "span" })).toBeNull();
  });

  it("shows the experimental anomaly as a red warning with its own label, thresholds and count", async () => {
    const exp = { status: "EXPERIMENTAL_ANOMALY", red: true, buzzer: true, expEnabled: true, expReady: true, expAlarm: true, expCount: 3, expRequired: 3,
      expTempSupport: false, expConfig: { mq6: 700, mq2: 1800, mq6_clear: 650, mq2_clear: 1650, temp_c: 30, warmup_s: 120 }, mq6: 760 };
    const onError = await show("en", en, snapshot(1000, exp));
    expect(screen.getByRole("alert").textContent).toContain("Possible gas / smoke hazard — experimental detection");
    expect(screen.queryByText("Gas alarm reported")).toBeNull();
    expect(screen.getByText("MQ-6 ≥ 700 · MQ-2 ≥ 1800")).toBeTruthy();
    expect(screen.getByText("MQ-6 < 650 · MQ-2 < 1650")).toBeTruthy();
    expect(screen.getByText("Anomaly detected")).toBeTruthy();
    expect(onError).not.toHaveBeenCalled();
    cleanup();
    for (const [locale, messages] of [["hi", hi], ["kn", kn]] as const) {
      expect(await show(locale, messages, snapshot(1000, exp))).not.toHaveBeenCalled();
      cleanup();
    }
  });

  for (const [locale, messages] of [["hi", hi], ["kn", kn]] as const) {
    it(`renders without missing translations (${locale})`, async () => {
      const onError = await show(locale, messages, snapshot(1000, { baselineReady: false, mq6Threshold: 0, mq2Threshold: 0, status: "WAITING_FOR_BASELINE" }));
      expect(onError).not.toHaveBeenCalled();
    });
  }
});

describe("guided ESP32 setup", () => {
  const empty = () => ({ ...snapshot(1000), device: null, latest: null, readings: [], lastValidGas: null, lastValidEnv: null });

  it("members see a read-only message, no credential controls", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, data: empty() }), { status: 200 })));
    await act(async () => {
      render(createElement(NextIntlClientProvider, { locale: "en", messages: en, timeZone: "Asia/Kolkata" } as never, createElement(LiveDashboard, { isAdmin: false })));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.getByText(/Ask your household administrator/)).toBeTruthy();
    expect(screen.queryByText("Register my ESP32")).toBeNull();
  });

  for (const [locale, messages] of [["hi", hi], ["kn", kn]] as const) {
    it(`setup and credentials render without missing translations (${locale})`, async () => {
      vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify({ ok: true, data: String(url).includes("/devices/register")
        ? { deviceId: "11111111-2222-3333-4444-555555555555", serial: "JK-NEW01", secret: "s3cr3t-value-s3cr3t-value" } : empty() }), { status: 200 })));
      const onError = vi.fn();
      await act(async () => {
        render(createElement(NextIntlClientProvider, { locale, messages, timeZone: "Asia/Kolkata", onError } as never, createElement(LiveDashboard, { isAdmin: true })));
      });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      await act(async () => { document.querySelector("form")!.requestSubmit(); await new Promise((r) => setTimeout(r, 20)); });
      expect(screen.getByText(/JK_DEVICE_SECRET=/)).toBeTruthy();
      expect(screen.getAllByText("npm run bridge").length).toBeGreaterThan(0);
      expect(onError).not.toHaveBeenCalled();
    });
  }

  it("an administrator registers the unit; the one-time credentials stay up after the device appears", async () => {
    let paired = false;
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes("/devices/register")) {
        paired = true;
        return new Response(JSON.stringify({ ok: true, data: { deviceId: "11111111-2222-3333-4444-555555555555", serial: "JK-NEW01", secret: "s3cr3t-value-s3cr3t-value" } }), { status: 200 });
      }
      const snap = paired ? { ...snapshot(1000), latest: null, readings: [] } : empty();
      return new Response(JSON.stringify({ ok: true, data: snap }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const onError = vi.fn();
    await act(async () => {
      render(createElement(NextIntlClientProvider, { locale: "en", messages: en, timeZone: "Asia/Kolkata", onError } as never, createElement(LiveDashboard, { isAdmin: true })));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const button = screen.getByText("Register my ESP32");
    await act(async () => { button.closest("form")!.requestSubmit(); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.getByText(/JK_DEVICE_SECRET=s3cr3t-value-s3cr3t-value/)).toBeTruthy();
    // the next poll returns the now-paired device: the panel must not disappear with the setup form
    await act(async () => { await new Promise((r) => setTimeout(r, 2300)); });
    expect(screen.getByText("Kitchen sensor")).toBeTruthy();
    expect(screen.getByText(/JK_DEVICE_SECRET=s3cr3t-value-s3cr3t-value/)).toBeTruthy();
    await act(async () => { screen.getByText("I have saved the credentials").click(); });
    expect(screen.queryByText(/JK_DEVICE_SECRET/)).toBeNull();
    expect(onError).not.toHaveBeenCalled();
  });
});
