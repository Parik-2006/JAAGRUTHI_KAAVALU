"""Feature engineering for Jagruthi Kaavalu sensor data. Mirrors lib/domain/features.ts.

All MQ values are raw 12-bit ADC counts, not gas concentration.
"""
from __future__ import annotations

import pandas as pd
import numpy as np

WINDOW = 8
FEATURES = [
    "mq6_adc", "mq2_adc", "temperature_celsius", "humidity_percent",
    "mq6_dev_pct", "mq2_dev_pct", "mq6_roll_mean", "mq2_roll_mean",
    "mq6_roll_std", "mq2_roll_std", "mq6_roc", "mq2_roc",
]
REQUIRED = ["session_id", "sampled_at", "mq6_adc", "mq2_adc", "temperature_celsius", "humidity_percent",
            "mq6_valid", "mq2_valid", "dht22_valid", "mq6_baseline", "mq2_baseline", "data_source"]


def load(paths: list[str], allow_mixed_sources: bool = False) -> pd.DataFrame:
    """Loads CSV exports. Refuses to mix real and simulated data unless explicitly allowed."""
    frames = [pd.read_csv(p, comment="#") for p in paths]
    df = pd.concat(frames, ignore_index=True)
    missing = [c for c in REQUIRED if c not in df.columns]
    if missing:
        raise ValueError(f"missing columns: {missing}")
    sources = set(df["data_source"].dropna().unique())
    real = {"REAL", "REAL_DURING_SOFTWARE_SIM"}
    if sources & real and sources - real and not allow_mixed_sources:
        raise ValueError(f"refusing to mix real and simulated sources: {sorted(sources)}")
    return df


def preprocess(df: pd.DataFrame) -> pd.DataFrame:
    """Dedupe, sort per session, keep fault flags, and drop rows whose gas sensors are invalid."""
    out = df.copy()
    out["sampled_at"] = pd.to_datetime(out["sampled_at"], utc=True)
    key = ["session_id", "sequence_number"] if "sequence_number" in out.columns else ["session_id", "sampled_at"]
    out = out.drop_duplicates(subset=key).sort_values(["session_id", "sampled_at"]).reset_index(drop=True)
    for c in ("mq6_valid", "mq2_valid", "dht22_valid"):
        out[c] = out[c].astype(str).str.lower().isin(["1", "true", "t"])
    out["fault"] = ~(out["mq6_valid"] & out["mq2_valid"])
    out = out[~out["fault"]].copy()
    # DHT gaps: forward-fill within a session (environment changes slowly), then session median
    for c in ("temperature_celsius", "humidity_percent"):
        out[c] = pd.to_numeric(out[c], errors="coerce")
        out[c] = out.groupby("session_id")[c].transform(lambda s: s.ffill().bfill())
        out[c] = out[c].fillna(out[c].median())
    return out.reset_index(drop=True)


def add_features(df: pd.DataFrame, window: int = WINDOW) -> pd.DataFrame:
    """Rolling features computed per session so nothing leaks across sessions."""
    out = df.copy()
    for s in ("mq6", "mq2"):
        v, b = out[f"{s}_adc"].astype(float), out[f"{s}_baseline"].astype(float)
        out[f"{s}_dev_pct"] = (v - b) / b * 100.0
        g = out.groupby("session_id")[f"{s}_adc"]
        out[f"{s}_roll_mean"] = g.transform(lambda x: x.rolling(window, min_periods=2).mean())
        out[f"{s}_roll_std"] = g.transform(lambda x: x.rolling(window, min_periods=2).std())
        out[f"{s}_roc"] = g.diff()
    return out.dropna(subset=FEATURES).reset_index(drop=True)


def split_by_session(df: pd.DataFrame, test_fraction: float = 0.3, seed: int = 42) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Holds out whole sessions (never interleaved rows) to avoid temporal leakage."""
    sessions = np.array(sorted(df["session_id"].unique()))
    rng = np.random.default_rng(seed)
    rng.shuffle(sessions)
    n_test = max(1, int(round(len(sessions) * test_fraction)))
    test = set(sessions[:n_test])
    return df[~df["session_id"].isin(test)].copy(), df[df["session_id"].isin(test)].copy()
