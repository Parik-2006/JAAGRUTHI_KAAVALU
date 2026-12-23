/* Imports ml/artifacts/results.json (produced locally by ml/train.py) into model_registry and
 * model_predictions. No model runs on the server, so there is no hosting or inference cost. */
import fs from "node:fs";
import postgres from "postgres";
import { loadEnv } from "./env";

loadEnv();
type Model = { name: string; version: string; algorithm: string; features: string[]; training_config: object; provenance: object; metrics: object; limitations: string;
  predictions: { sampled_at: string; score?: number; is_anomaly?: boolean; cluster?: number; features: Record<string, number> }[] };

const file = process.argv[2] ?? "ml/artifacts/results.json";
const { models } = JSON.parse(fs.readFileSync(file, "utf8")) as { models: Model[] };
const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
for (const m of models) {
  await sql.begin(async (tx) => {
    const [row] = await tx`insert into public.model_registry (name, version, algorithm, features, training_config, provenance, metrics, limitations)
      values (${m.name}, ${m.version}, ${m.algorithm}, ${tx.json(m.features)}, ${tx.json(m.training_config as never)}, ${tx.json(m.provenance as never)},
              ${tx.json(m.metrics as never)}, ${m.limitations})
      on conflict (name, version) do update set metrics = excluded.metrics returning id`;
    await tx`delete from public.model_predictions where model_id = ${row!.id}`;
    for (const p of m.predictions) {
      await tx`insert into public.model_predictions (model_id, sampled_at, anomaly_score, is_anomaly, cluster, features)
        values (${row!.id}, ${p.sampled_at}, ${p.score ?? null}, ${p.is_anomaly ?? null}, ${p.cluster ?? null}, ${tx.json(p.features)})`;
    }
    console.log(`imported ${m.name} ${m.version} (${m.predictions.length} predictions)`);
  });
}
await sql.end();
