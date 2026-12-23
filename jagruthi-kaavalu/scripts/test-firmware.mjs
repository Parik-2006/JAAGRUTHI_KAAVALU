// Cross-platform firmware detection test (Windows, macOS, Linux). Needs g++ on PATH.
// Compiles firmware/test/detection_test.cpp into the OS temp folder and runs it.
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const exe = path.join(os.tmpdir(), `jk_detection_test${process.platform === "win32" ? ".exe" : ""}`);
const build = spawnSync("g++", ["-std=c++17", "-Wall", "-Wextra", "-I", "firmware/jagruthi_kaavalu", "firmware/test/detection_test.cpp", "-o", exe], { stdio: "inherit" });
if (build.error) { console.error("g++ not found on PATH:", build.error.message); process.exit(1); }
if (build.status !== 0) process.exit(build.status ?? 1);
const run = spawnSync(exe, { stdio: "inherit" });
if (run.status !== 0) process.exit(run.status ?? 1);

// provisional experimental anomaly detector (firmware/jk_live_usb/experimental_detector.h)
const exe2 = path.join(os.tmpdir(), `jk_experimental_test${process.platform === "win32" ? ".exe" : ""}`);
const build2 = spawnSync("g++", ["-std=c++14", "-Wall", "-Wextra", "-I", "firmware/jk_live_usb", "firmware/test/experimental_test.cpp", "-o", exe2], { stdio: "inherit" });
if (build2.status !== 0) process.exit(build2.status ?? 1);
const run2 = spawnSync(exe2, { stdio: "inherit" });
process.exit(run2.status ?? 1);
