/* USB serial bridge: ESP32 (firmware/jk_live_usb) on a COM port -> POST /api/device/telemetry.
 *
 *   npm run bridge                 uses JK_SERIAL_PORT (default COM10)
 *   npm run bridge -- --port COM7  another port
 *   npm run bridge -- --quiet      hide the board's readable block (one summary line per reading instead)
 *
 * It stands in for Arduino Serial Monitor (only one program can open a COM port): the board's output is
 * shown here, and what you type is sent to the board (B = baseline, 1 = simulate leak, 0 = stop,
 * E = experimental anomaly detection on/off, W = the board's own Wi-Fi uplink on/off).
 * While the board uploads over Wi-Fi ("net":"wifi") the bridge only displays: two uploads of one reading
 * would be stored twice.
 * Bridge-only keys: P = request a pairing code for this device, H = help, Q = quit.
 *
 * Device credentials come from .env.device.local (git-ignored, never printed):
 *   JK_DEVICE_ID=<device uuid>          JK_DEVICE_SECRET=<secret shown once by the engineering console>
 * Optional: JK_SERIAL_PORT=COM10, JK_BRIDGE_API=http://localhost:3000 (default: APP_URL from .env.local).
 *
 * The device authenticates exactly as the Wi-Fi firmware would (Bearer <id>.<secret>); the server stores
 * readings in the household database of the device's current pairing. Windows only (the port is opened
 * through .NET System.IO.Ports in Windows PowerShell, so no native npm module is needed). DTR and RTS are
 * kept low so opening the port does not reset the ESP32. */
import { spawn, type ChildProcess } from "node:child_process";
import readline from "node:readline";
import { loadEnv } from "./env";
import { nextBatch, parseLine, telemetryBody, type Sample } from "./bridge/protocol";

loadEnv(".env.device.local");
loadEnv(".env.local");

const argv = process.argv.slice(2);
const opt = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const PORT = (opt("port") ?? process.env.JK_SERIAL_PORT ?? "COM10").toUpperCase();
const QUIET = argv.includes("--quiet");
const API = (process.env.JK_BRIDGE_API || process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, "");
const DEVICE_ID = (process.env.JK_DEVICE_ID ?? "").trim();
const SECRET = (process.env.JK_DEVICE_SECRET ?? "").trim();
const MAX_QUEUE = 240;          // 10 minutes at 2.5 s; older samples are dropped (the server flags the gap)

const say = (s: string) => process.stdout.write(`\x1b[36m[bridge]\x1b[0m ${s}\n`);
const warn = (s: string) => process.stdout.write(`\x1b[33m[bridge]\x1b[0m ${s}\n`);

if (process.platform !== "win32") { warn("This bridge uses Windows PowerShell to open the COM port; run it on Windows."); process.exit(1); }
if (!/^COM\d{1,3}$/.test(PORT)) { warn(`Invalid port "${PORT}" (expected COM<number>).`); process.exit(1); }
const credsOk = /^[0-9a-f-]{36}$/.test(DEVICE_ID) && /^[A-Za-z0-9_-]{20,128}$/.test(SECRET);
if (!credsOk) {
  warn("Device credentials are missing or malformed: readings will be shown here but NOT uploaded.");
  warn("Create .env.device.local with JK_DEVICE_ID and JK_DEVICE_SECRET (see docs/hardware/LIVE_DASHBOARD_USB_BRIDGE.md).");
}
const auth = `Bearer ${DEVICE_ID}.${SECRET}`;

// ---------------------------------------------------------------- serial port (PowerShell helper)
const PS = `
$ErrorActionPreference = 'Stop'
$p = New-Object System.IO.Ports.SerialPort $env:JK_PORT, 115200, 'None', 8, 'One'
$p.DtrEnable = $false; $p.RtsEnable = $false; $p.ReadTimeout = 200; $p.NewLine = "\`n"
$p.Encoding = [System.Text.Encoding]::ASCII
try { $p.Open() } catch { [Console]::Out.WriteLine('@@ERR ' + $_.Exception.Message); [Console]::Out.Flush(); [Environment]::Exit(2) }
[Console]::Out.WriteLine('@@OPEN'); [Console]::Out.Flush()
# A StreamReader on the raw stdin stream: [Console]::In.ReadLineAsync() blocks on .NET Framework
$in = New-Object System.IO.StreamReader([Console]::OpenStandardInput())
$pending = $in.ReadLineAsync()
try {
  while ($true) {
    if ($pending.IsCompleted) {
      $cmd = $pending.Result
      if ($cmd -eq $null) { break }
      $p.Write($cmd)
      $pending = $in.ReadLineAsync()
    }
    try { $line = $p.ReadLine(); [Console]::Out.WriteLine($line.TrimEnd("\`r")); [Console]::Out.Flush() }
    catch [System.TimeoutException] { }
  }
} catch { [Console]::Out.WriteLine('@@ERR ' + $_.Exception.Message); [Console]::Out.Flush(); if ($p.IsOpen) { $p.Close() }; [Environment]::Exit(3) }
if ($p.IsOpen) { $p.Close() }
[Environment]::Exit(0)
`;

let child: ChildProcess | null = null;
let stopping = false;
let portOpen = false;

function openPort() {
  if (stopping) return;
  // -EncodedCommand (UTF-16LE base64) avoids every command-line quoting problem
  const c = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(PS, "utf16le").toString("base64")], {
    env: { ...process.env, JK_PORT: PORT, JK_DEVICE_SECRET: "" }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  });
  child = c;
  readline.createInterface({ input: c.stdout! }).on("line", onBoardLine);
  c.stderr!.on("data", () => { /* PowerShell noise; real errors arrive as @@ERR */ });
  c.on("exit", () => {
    child = null;
    if (portOpen) warn(`${PORT} closed.`);
    portOpen = false;
    if (!stopping) setTimeout(openPort, 3000);
  });
}

let lastErr = "";
function onBoardLine(line: string) {
  if (line === "@@OPEN") { portOpen = true; lastErr = ""; say(`${PORT} open at 115200 baud. Waiting for readings (one every 2.5 s)…`); return; }
  if (line.startsWith("@@ERR ")) {
    const msg = line.slice(6);
    if (msg !== lastErr) {
      lastErr = msg;
      warn(`Cannot use ${PORT}: ${msg}`);
      if (/denied|in use/i.test(msg)) warn("Close Arduino Serial Monitor / Serial Plotter (only one program can open the port). Retrying every 3 s…");
      else warn("Check the USB cable and the port number (Device Manager > Ports). Retrying every 3 s…");
    }
    return;
  }
  if (line.includes("@JK {")) {
    const parsed = parseLine(line);
    if (!parsed) { warn("Ignored an incomplete reading line."); return; }
    onSample({ ...parsed, at: Date.now() });
    return;
  }
  if (!QUIET) process.stdout.write(line + "\n");
}

// ---------------------------------------------------------------- upload
const queue: Sample[] = [];
let inflight = false;
let backoff = 0;
let retryTimer: NodeJS.Timeout | null = null;
let authFailed = false;
let pairedState: boolean | null = null;
let stored = 0;
let lastBoot = "";
let lastSeq = -1;
let resets = 0;
let boardUploads = false;
const session = Date.now().toString(36);

function onSample(s: Sample) {
  // A restart normally changes the firmware's boot id; a sequence that goes backwards under the same id is
  // a restart too. The upload boot id adds this bridge session and a reset counter, so a repeated firmware
  // boot id can never make new readings collide with stored ones (which the server would drop as duplicates).
  if (s.boot !== lastBoot || s.seq <= lastSeq) {
    if (lastBoot) say(`The board restarted (boot ${s.boot}). Press B again in clean air once the sensors have warmed up.`);
    if (s.boot === lastBoot) resets++;
    lastBoot = s.boot;
  }
  lastSeq = s.seq;
  s.bootId = `usb-${s.boot}-${session}${resets ? `-${resets}` : ""}`;
  if (QUIET) {
    say(`#${s.seq} MQ-6 ${s.mq6} MQ-2 ${s.mq2} T ${s.t ?? "--"} H ${s.h ?? "--"} IR ${s.ir ? "object" : "none"} ` +
      `red ${s.r ? "ON" : "off"} blue ${s.bl} buzzer ${s.bz ? "ON" : "off"} high ${s.hc}/${s.hr} ${s.st}` +
      (s.xm === undefined ? "" : ` exp ${!s.xm ? "off" : s.xa ? "ANOMALY" : s.xi ? `${s.xn}/${s.xr}` : "warming up"}`));
  }
  const byWifi = s.net === "wifi";
  if (byWifi !== boardUploads) {
    boardUploads = byWifi;
    if (byWifi) { queue.length = 0; say("The board uploads over Wi-Fi itself: this window only displays (no upload from here). W switches it to USB."); }
    else say("The board's Wi-Fi uplink is off: this bridge uploads the readings.");
  }
  if (byWifi || !credsOk || authFailed) return;
  queue.push(s);
  if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
  if (!retryTimer) void flush();
}

async function flush() {
  if (inflight || !queue.length || authFailed) return;
  inflight = true;
  const batch = nextBatch(queue);
  try {
    const res = await fetch(`${API}/api/device/telemetry`, {
      method: "POST", headers: { "content-type": "application/json", authorization: auth },
      body: JSON.stringify(telemetryBody(batch, Date.now())), signal: AbortSignal.timeout(8000),
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; data?: { inserted: number; paired: boolean }; error?: { code: string } } | null;
    if (res.ok && json?.ok) {
      queue.splice(0, batch.length);
      backoff = 0;
      stored += json.data!.inserted;
      if (pairedState !== json.data!.paired) {
        pairedState = json.data!.paired;
        if (pairedState) say(`Uploading to ${API}: readings are stored for the paired household.`);
        else warn("This device is not paired to a household, so the server DISCARDS its readings. Press P for a pairing code, then pair it in Manage household > Device.");
      }
      if (pairedState && stored > 0 && stored % 40 === 0) say(`${stored} readings stored this session.`);
    } else {
      const code = json?.error?.code ?? `HTTP ${res.status}`;
      if (res.status === 401) {
        authFailed = true; queue.length = 0;
        warn("The server rejected the device credentials (DEVICE_UNAUTHORIZED). Check JK_DEVICE_ID / JK_DEVICE_SECRET in .env.device.local and restart the bridge.");
      } else if (res.status === 400) {
        queue.splice(0, batch.length);   // a malformed batch would be refused forever
        warn(`The server refused a batch (${code}); it was dropped.`);
      } else {
        throw new Error(code === "TENANT_UPGRADE_REQUIRED" || code === "DATABASE_UPGRADE_REQUIRED"
          ? `${code}: run the database migration (see docs/hardware/LIVE_DASHBOARD_USB_BRIDGE.md)` : code);
      }
    }
  } catch (e) {
    backoff = Math.min(backoff + 1, 4);
    const wait = 2000 * 2 ** (backoff - 1);
    warn(`Upload failed (${(e as Error).message}); ${queue.length} reading(s) kept, retrying in ${wait / 1000} s. Is the app running (npm run dev:all)?`);
    retryTimer = setTimeout(() => { retryTimer = null; void flush(); }, wait);
  } finally {
    inflight = false;
  }
  if (!retryTimer && queue.length && !authFailed) setImmediate(() => void flush());
}

async function requestPairingCode() {
  if (!credsOk) { warn("Set the device credentials first."); return; }
  try {
    const res = await fetch(`${API}/api/device/pairing-code`, { method: "POST", headers: { authorization: auth }, signal: AbortSignal.timeout(8000) });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; data?: { code: string; expiresInSeconds: number }; error?: { code: string } } | null;
    if (res.ok && json?.ok) say(`Pairing code: ${json.data!.code} (valid ${Math.round(json.data!.expiresInSeconds / 60)} min). Enter it in Manage household > Device.`);
    else warn(`No pairing code: ${json?.error?.code ?? `HTTP ${res.status}`}${json?.error?.code === "DEVICE_ALREADY_PAIRED" ? " (this device is already paired)" : ""}`);
  } catch (e) { warn(`No pairing code: ${(e as Error).message}`); }
}

// ---------------------------------------------------------------- keyboard
function help() {
  say("Keys (type, then Enter):  B = baseline in clean air   1 = simulate leak   0 = stop simulation");
  say("                          E = experimental anomaly detection on/off (kept across restarts)");
  say("                          W = board's Wi-Fi uplink on/off (firmware 1.2.0+ built with Wi-Fi)");
  say("                          P = pairing code             H = help             Q = quit");
}
readline.createInterface({ input: process.stdin }).on("line", (raw) => {
  const k = raw.trim().toUpperCase();
  if (!k) return;
  if (k === "Q" || k === "QUIT" || k === "EXIT") return shutdown();
  if (k === "H" || k === "HELP" || k === "?") return help();
  if (k === "P") { void requestPairingCode(); return; }
  if (["B", "1", "0", "E", "X", "W"].includes(k)) {
    if (!child || !portOpen) { warn(`${PORT} is not open; command not sent.`); return; }
    child.stdin!.write(k + "\n");
    if (k === "1") warn("Software simulation: red LED and buzzer ON. The app records a 'Device test' alert, kept apart from real incidents and not pushed to the household.");
    if (k === "E") say("Experimental anomaly detection toggled on the board (see the board's reply above; the setting is kept across restarts).");
    return;
  }
  warn(`Unknown key "${raw.trim()}". Press H for help.`);
});

function shutdown() {
  stopping = true;
  say("Stopping…");
  try { child?.stdin?.end(); } catch { /* already closed */ }
  setTimeout(() => { child?.kill(); process.exit(0); }, 800);
}
process.on("SIGINT", shutdown);

say(`Jaagruthi Kaavalu USB bridge: ${PORT} -> ${API}/api/device/telemetry${credsOk ? ` (device ${DEVICE_ID.slice(0, 8)}…)` : ""}`);
help();
openPort();
