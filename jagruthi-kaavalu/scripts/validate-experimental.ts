/* Validates the provisional gas / smoke anomaly thresholds against the recorded physical datasets.
 *
 *   npm run validate:experimental                       # default thresholds, ../DATASET
 *   npm run validate:experimental -- --dir <folder> --mq6 700 --mq2 1800 --mq6-clear 650 --mq2-clear 1650 \
 *                                    --trigger 3 --clear 4 --warmup 120 --baseline
 *
 * READ-ONLY: the CSV files are only read, never modified, moved or rewritten.
 * For every CSV: per-sensor min / max / mean / standard deviation / largest step, calibration segments,
 * runs of consecutive elevated samples, then a replay through the detector (incidents, alarm duration).
 * Recordings that continue one another (uptime picks up within a few samples) are also replayed as one
 * session. With the default configuration the same files are replayed through the firmware's C++ detector
 * (needs g++ on PATH) and the per-sample alarm state must match exactly.
 *
 * Acceptance (default configuration): no incident in normal air or IR-hand-only recordings, at least one
 * incident in each lighter recording. Lighter data are a stand-in for gas / smoke exposure, NOT confirmed
 * LPG or fire data. Exit code 1 if acceptance or parity fails. */
import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_EXP_CONFIG, parseDatasetCsv, replay, runLengths, seriesStats,
  type DatasetRow, type ExpConfig,
} from "../src/lib/domain/experimental-detection";

const args = process.argv.slice(2);
const opt = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const num = (k: string, d: number) => (opt(k) === undefined ? d : Number(opt(k)));
const dir = path.resolve(opt("dir") ?? path.join(process.cwd(), "..", "DATASET"));
const cfg: ExpConfig = {
  ...DEFAULT_EXP_CONFIG,
  mq6Trigger: num("mq6", DEFAULT_EXP_CONFIG.mq6Trigger), mq2Trigger: num("mq2", DEFAULT_EXP_CONFIG.mq2Trigger),
  mq6Clear: num("mq6-clear", DEFAULT_EXP_CONFIG.mq6Clear), mq2Clear: num("mq2-clear", DEFAULT_EXP_CONFIG.mq2Clear),
  triggerCount: num("trigger", DEFAULT_EXP_CONFIG.triggerCount), clearCount: num("clear", DEFAULT_EXP_CONFIG.clearCount),
  warmupMs: num("warmup", DEFAULT_EXP_CONFIG.warmupMs / 1000) * 1000, tempSupportC: num("temp", DEFAULT_EXP_CONFIG.tempSupportC),
  requireBaseline: args.includes("--baseline"),
};
const isDefault = JSON.stringify(cfg) === JSON.stringify(DEFAULT_EXP_CONFIG);

let files: string[];
try { files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".csv")).sort(); }
catch { console.error(`Dataset folder not found: ${dir}  (use --dir)`); process.exit(2); }
if (!files.length) { console.error(`No CSV files in ${dir}`); process.exit(2); }

const f1 = (x: number) => x.toFixed(1);
const kind = (name: string, rows: DatasetRow[]) => {
  const l = `${name} ${rows[0]?.label ?? ""}`.toLowerCase();
  return l.includes("lighter") ? "lighter" : l.includes("normal") ? "normal" : l.includes("ir_hand") || l.includes("ir hand") ? "ir" : "other";
};

console.log(`Experimental detector ${cfg.id}${isDefault ? "" : " (custom)"}: trigger MQ-6 >= ${cfg.mq6Trigger} or MQ-2 >= ${cfg.mq2Trigger} ` +
  `x${cfg.triggerCount}; clear MQ-6 < ${cfg.mq6Clear} and MQ-2 < ${cfg.mq2Clear} x${cfg.clearCount}; warm-up ${cfg.warmupMs / 1000} s; ` +
  `temperature >= ${cfg.tempSupportC} C is evidence only${cfg.requireBaseline ? "; baseline required" : ""}`);
console.log(`Datasets (read-only): ${dir}\n`);

const failures: string[] = [];
const loaded: { file: string; rows: DatasetRow[] }[] = [];
for (const file of files) {
  const rows = parseDatasetCsv(readFileSync(path.join(dir, file), "utf8"));
  if (!rows.length) continue;
  loaded.push({ file, rows });
  const k = kind(file, rows);
  const segs: string[] = [];
  rows.forEach((r, i) => { if (i === 0 || r.calibration !== rows[i - 1]!.calibration) segs.push(`${r.calibration}@${i}`); });
  const up = rows.filter((r) => r.uptimeMs !== null).map((r) => r.uptimeMs!);
  console.log(`== ${file}  (${rows.length} samples, ${k}${up.length ? `, uptime ${Math.round(up[0]! / 1000)}-${Math.round(up.at(-1)! / 1000)} s` : ", no uptime column values"})`);
  console.log(`   calibration: ${segs.join(" -> ")}   IR object samples: ${rows.filter((r) => r.ir).length}`);
  for (const [name, xs] of [["MQ-6", rows.map((r) => r.mq6)], ["MQ-2", rows.map((r) => r.mq2)],
    ["Temp", rows.map((r) => r.tempC).filter((x): x is number => x !== null)], ["Hum ", rows.map((r) => r.humidity).filter((x): x is number => x !== null)]] as const) {
    if (!xs.length) continue;
    const s = seriesStats([...xs]);
    console.log(`   ${name}  min ${f1(s.min)}  max ${f1(s.max)}  mean ${f1(s.mean)}  sd ${f1(s.sd)}  largest step ${f1(s.maxStep)}`);
  }
  const elevated = rows.map((r) => r.mq6 >= cfg.mq6Trigger || r.mq2 >= cfg.mq2Trigger);
  const runs = runLengths(elevated);
  const r = replay(rows, cfg);
  const alarmS = r.alarms.filter(Boolean).length;
  console.log(`   elevated samples ${elevated.filter(Boolean).length}, runs [${runs.join(", ")}], runs >= ${cfg.triggerCount}: ${runs.filter((x) => x >= cfg.triggerCount).length}`);
  console.log(`   replay: ${r.incidents.length} incident(s) ${r.incidents.map((i) => `[${i.start}-${i.end ?? "end"}]`).join(" ")}, ` +
    `alarm ${alarmS} samples, valid (initialized) ${r.readySamples}/${rows.length}, temperature-support samples ${r.tempSupportSamples}\n`);
  if (isDefault) {
    if ((k === "normal" || k === "ir") && r.incidents.length > 0) failures.push(`${file}: ${r.incidents.length} false alarm(s) in ${k} air`);
    if (k === "lighter" && r.incidents.length === 0) failures.push(`${file}: lighter exposure not detected`);
  }
}

// recordings that continue one another (next file's first uptime within 10 s of the previous file's last)
const sessions: { file: string; rows: DatasetRow[] }[][] = [];
for (const d of [...loaded].filter((x) => x.rows[0]!.uptimeMs !== null).sort((a, b) => a.rows[0]!.uptimeMs! - b.rows[0]!.uptimeMs!)) {
  const last = sessions.at(-1)?.at(-1);
  const gap = last ? d.rows[0]!.uptimeMs! - last.rows.at(-1)!.uptimeMs! : Infinity;
  if (last && gap > 0 && gap <= 10_000) sessions.at(-1)!.push(d); else sessions.push([d]);
}
for (const s of sessions.filter((x) => x.length > 1)) {
  const r = replay(s.flatMap((x) => x.rows), cfg);
  let off = 0;
  const where = (i: number) => { off = 0; for (const x of s) { if (i < off + x.rows.length) return `${x.file}#${i - off}`; off += x.rows.length; } return "?"; };
  console.log(`== continuous session: ${s.map((x) => x.file).join(" + ")}`);
  console.log(`   replay: ${r.incidents.length} incident(s) ${r.incidents.map((i) => `[${where(i.start)} - ${i.end === null ? "end" : where(i.end)}]`).join(" ")}\n`);
}

// parity with the firmware's C++ detector
if (isDefault) {
  const exe = path.join(os.tmpdir(), `jk_experimental_test${process.platform === "win32" ? ".exe" : ""}`);
  const build = spawnSync("g++", ["-std=c++14", "-Wall", "-Wextra", "-I", "firmware/jk_live_usb", "firmware/test/experimental_test.cpp", "-o", exe], { encoding: "utf8" });
  if (build.error) console.log("Firmware parity: SKIPPED (g++ not found on PATH)");
  else if (build.status !== 0) { console.error(build.stderr); failures.push("firmware detector did not compile"); }
  else {
    const run = spawnSync(exe, loaded.map((x) => path.join(dir, x.file)), { encoding: "utf8" });
    if (run.status !== 0) failures.push(`firmware detector checks failed: ${run.stderr || run.stdout}`);
    else {
      const lines = run.stdout.trim().split(/\r?\n/);
      let same = 0;
      loaded.forEach((x, i) => {
        const [, alarms] = (lines[i] ?? "").split("|");
        const mine = replay(x.rows, cfg).alarms.map((a) => (a ? "1" : "0")).join("");
        if (alarms === mine) same++; else failures.push(`${x.file}: firmware and app detectors disagree`);
      });
      console.log(`Firmware parity: ${same}/${loaded.length} files identical sample by sample (C++ experimental_detector.h vs TypeScript)`);
    }
  }
}

if (failures.length) { console.log(`\nVALIDATION FAILED:\n - ${failures.join("\n - ")}`); process.exit(1); }
console.log(isDefault ? "\nVALIDATION PASSED: no false alarms in normal air or IR-hand recordings; every lighter recording detected." :
  "\nCustom configuration replayed (acceptance and firmware parity apply to the default configuration only).");
