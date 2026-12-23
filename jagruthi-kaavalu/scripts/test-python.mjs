// Cross-platform ML test runner. Prefers the isolated environment ml/.venv (create it with:
//   python -m venv ml/.venv && ml/.venv/[Scripts|bin]/python -m pip install numpy pandas scikit-learn joblib pytest)
// and falls back to python3 / python / py on PATH.
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const venv = path.join("ml", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const candidates = existsSync(venv) ? [[venv]] : [["python3"], ["python"], ["py", "-3"]];
for (const [cmd, ...pre] of candidates) {
  const probe = spawnSync(cmd, [...pre, "-c", "import pytest"], { stdio: "ignore" });
  if (probe.error || probe.status !== 0) continue;
  const r = spawnSync(cmd, [...pre, "-m", "pytest", "-q", "ml/tests", ...process.argv.slice(2)], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}
console.error("No Python with pytest found. Create ml/.venv (see the header of scripts/test-python.mjs).");
process.exit(1);
