/* Writes ml/data/simulated_dataset.csv by running the 25 scenarios through the virtual
 * device. Every row is SIMULATED. It exists to test the ML pipeline end to end; it is not
 * gas measurement data and must never be reported as such. */
import fs from "node:fs";
import { SCENARIOS } from "../src/simulation/scenarios";
import { advance, initialSimState } from "../src/lib/domain/simulation";
import { rngFor } from "../src/lib/domain/rng";

const seeds = [11, 22, 33, 44];
const rows: string[] = ["session_id,scenario,step,sampled_at,mq6_adc,mq2_adc,temperature_celsius,humidity_percent,ir_detected,mq6_valid,mq2_valid,dht22_valid,mq6_baseline,mq2_baseline,warning,data_source"];
const t0 = Date.parse("2026-11-01T00:00:00Z");
let session = 0;
for (const seed of seeds) for (const sc of SCENARIOS) {
  session++;
  let st = initialSimState();
  for (let i = 0; i < sc.steps; i++) {
    const r = advance(st, sc.frame(i, rngFor(seed, i)), i);
    st = r.state;
    if (!r.local) continue;
    const l = r.local;
    const at = new Date(t0 + session * 3_600_000 + i * 2500).toISOString();
    rows.push([`sim-${seed}-${sc.id}`, sc.key, i, at, l.mq6 ?? "", l.mq2 ?? "", l.temperature ?? "", l.humidity ?? "", l.ir ? 1 : 0,
      l.mq6Valid ? 1 : 0, l.mq2Valid ? 1 : 0, l.dhtValid ? 1 : 0, 239, 775, l.warning ? 1 : 0, "SIMULATED"].join(","));
  }
}
fs.writeFileSync("ml/data/simulated_dataset.csv", rows.join("\n") + "\n");
console.log(`wrote ${rows.length - 1} SIMULATED rows from ${session} scenario runs`);
