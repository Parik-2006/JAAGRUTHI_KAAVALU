# AIML research methodology

## Data situation

There are no verified, labelled LPG leak measurements. Available data is ambient air (and, once collected, real ambient sessions exported as CSV). The recorded reference summary from earlier testing is in `ml/data/reference_seed.csv`; it is five summary numbers, not a time series, and is not used for training.

To exercise the pipeline end to end, `npm run ml:dataset` generates `ml/data/simulated_dataset.csv` (4,960 rows, 100 runs of the 25 scenarios, every row `data_source=SIMULATED`). Results trained on it are labelled SIMULATED in provenance and limitations, and only test the software.

## Pipeline (`ml/features.py`, `ml/train.py`)

```mermaid
flowchart LR
  CSV[session CSV exports] --> L[load: refuse to mix REAL and SIMULATED]
  L --> P[preprocess: dedupe, sort, drop invalid gas rows, fill DHT gaps per session]
  P --> F[features per session: deviation %, rolling mean/std (8), rate of change]
  F --> S[split by whole session, 30 % held out]
  S --> IF[Isolation Forest on ambient training sessions]
  S --> KM[K-Means k=2..5 by silhouette]
  IF & KM --> R[results.json + joblib] --> I[npm run ml:import → model_registry]
```

- Features mirror `src/lib/domain/features.ts`. IR is excluded: it measures proximity, not gas or occupancy.
- Splitting by session prevents temporal leakage between overlapping rolling windows.
- Isolation Forest is trained as a novelty detector on ambient sessions only; the cut-off is the 98th percentile of training scores.

## Results recorded on 29 Nov 2026 (SIMULATED data, software check only)

Isolation Forest: 196 ambient training rows, 1,430 held-out rows. Held-out ambient rows flagged: 0.28 %. Held-out rows where the rule-based detector was warning: 44.9 % flagged. K-Means: k = 3, silhouette 0.335.

These numbers show that the pipeline separates simulated leak-like shapes from simulated ambient noise. They are not sensitivity, specificity or accuracy for LPG, and must not be presented as such.

## Rules

- No accuracy claims without validated labels. `metrics.simulated_check` is explicitly marked as a software test.
- ML is advisory, runs offline, and cannot delay or suppress local warnings or protective action.
- Provenance (dataset file, rows, sessions, source, split, seed), features, config and limitations are stored with every model version.
- `npm run test:py` runs 6 pytest checks: feature definitions, no cross-session leakage, invalid-row removal, refusal to mix sources, session-level split, labelled and reproducible training.

## Next steps with real data

Collect several supervised ambient sessions on different days (engineer console → Data collection), label them, export CSV, run `python3 ml/train.py exports/*.csv`, then `npm run ml:import`. Compare baseline drift across sessions before trusting any anomaly result.
