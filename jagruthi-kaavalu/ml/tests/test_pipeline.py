import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from features import add_features, load, preprocess, split_by_session  # noqa: E402
import train  # noqa: E402

DATA = Path(__file__).resolve().parents[1] / "data" / "simulated_dataset.csv"


def frame(rows):
    base = {"sampled_at": "2026-01-01T00:00:00Z", "temperature_celsius": 27.0, "humidity_percent": 44.0, "mq6_valid": 1,
            "mq2_valid": 1, "dht22_valid": 1, "mq6_baseline": 239, "mq2_baseline": 775, "data_source": "SIMULATED", "mq2_adc": 775}
    return pd.DataFrame([{**base, **r} for r in rows])


def test_features_match_typescript_definitions():
    df = frame([{"session_id": "a", "sampled_at": f"2026-01-01T00:00:0{i}Z", "mq6_adc": v} for i, v in enumerate([239, 263, 287])])
    f = add_features(preprocess(df), window=2)
    assert f["mq6_dev_pct"].round(1).tolist() == [10.0, 20.1]
    assert f["mq6_roc"].tolist() == [24.0, 24.0]
    assert f["mq6_roll_mean"].tolist() == [251.0, 275.0]


def test_rolling_features_do_not_cross_sessions():
    rows = [{"session_id": "a", "sampled_at": "2026-01-01T00:00:00Z", "mq6_adc": 239},
            {"session_id": "a", "sampled_at": "2026-01-01T00:00:01Z", "mq6_adc": 240},
            {"session_id": "b", "sampled_at": "2026-01-01T00:00:02Z", "mq6_adc": 900},
            {"session_id": "b", "sampled_at": "2026-01-01T00:00:03Z", "mq6_adc": 901}]
    f = add_features(preprocess(frame(rows)), window=2)
    assert f.loc[f.session_id == "b", "mq6_roc"].tolist() == [1.0]


def test_invalid_sensor_rows_and_duplicates_are_removed():
    rows = [{"session_id": "a", "mq6_adc": 239}, {"session_id": "a", "mq6_adc": 239},
            {"session_id": "a", "sampled_at": "2026-01-01T00:00:05Z", "mq6_adc": 0, "mq6_valid": 0}]
    p = preprocess(frame(rows))
    assert len(p) == 1


def test_refuses_to_mix_real_and_simulated(tmp_path):
    a, b = tmp_path / "a.csv", tmp_path / "b.csv"
    frame([{"session_id": "s", "mq6_adc": 239}]).to_csv(a, index=False)
    frame([{"session_id": "r", "mq6_adc": 239, "data_source": "REAL"}]).to_csv(b, index=False)
    with pytest.raises(ValueError, match="refusing to mix"):
        load([str(a), str(b)])


def test_split_holds_out_whole_sessions():
    df = pd.DataFrame({"session_id": [f"s{i // 5}" for i in range(50)], "x": range(50)})
    tr, te = split_by_session(df)
    assert set(tr.session_id).isdisjoint(set(te.session_id))
    assert len(tr) + len(te) == 50


@pytest.mark.skipif(not DATA.exists(), reason="run scripts/export-sim-dataset.ts first")
def test_training_on_simulated_data_is_labelled_and_reproducible(tmp_path):
    r1 = train.run([str(DATA)], tmp_path / "a", seed=1)
    r2 = train.run([str(DATA)], tmp_path / "b", seed=1)
    iso = r1["models"][0]
    assert iso["provenance"]["data_source"] == "SIMULATED"
    assert "SIMULATED" in iso["limitations"] and "no accuracy" in iso["limitations"]
    chk = iso["metrics"]["simulated_check"]
    # leak-like simulated rows should look less like ambient data than ambient rows do
    assert chk["flag_rate_rule_warning_rows"] > chk["flag_rate_ambient"]
    assert iso["metrics"] == r2["models"][0]["metrics"]
    assert json.loads((tmp_path / "a" / "results.json").read_text())["models"][1]["algorithm"] == "KMeans"
