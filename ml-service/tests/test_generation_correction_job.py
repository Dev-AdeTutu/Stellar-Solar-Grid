"""Tests for src/generation_correction_job.py (#1397). Synthetic data only."""

import json
import os
import sys

import numpy as np
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import generation_correction_job as job  # noqa: E402
import generation_forecast as gf  # noqa: E402


def _write_csv(tmp_path, rows):
    path = tmp_path / "pairs.csv"
    lines = ["predicted_wh,actual_wh"] + [f"{p},{a}" for p, a in rows]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return str(path)


def _synthetic(n, factor=0.9, seed=1):
    rng = np.random.default_rng(seed)
    predicted = rng.uniform(50, 800, size=n)
    actual = factor * predicted * (1 + rng.normal(0, 0.02, size=n))
    return predicted.tolist(), actual.tolist()


def test_fit_recovers_a_known_factor():
    predicted, actual = _synthetic(200, factor=0.9)
    model = job.fit_from_pairs(predicted, actual)
    assert model["factor"] == pytest.approx(0.9, abs=0.02)
    assert 0 < model["relative_spread"] < 0.1


def test_refuses_to_fit_under_seven_days_of_pairs():
    predicted, actual = _synthetic(job.MIN_PAIRS - 1)
    with pytest.raises(ValueError, match="at least 168"):
        job.fit_from_pairs(predicted, actual)


def test_reads_a_valid_csv(tmp_path):
    path = _write_csv(tmp_path, [(100, 90), (200, 185)])
    assert job.read_pairs_csv(path) == ([100.0, 200.0], [90.0, 185.0])


@pytest.mark.parametrize("rows", [
    [("abc", 1)],
    [(-5, 1)],
    [(1, -1)],
])
def test_rejects_bad_rows(tmp_path, rows):
    with pytest.raises(ValueError):
        job.read_pairs_csv(_write_csv(tmp_path, rows))


def test_rejects_a_csv_without_the_expected_columns(tmp_path):
    path = tmp_path / "bad.csv"
    path.write_text("a,b\n1,2\n", encoding="utf-8")
    with pytest.raises(ValueError, match="predicted_wh and actual_wh"):
        job.read_pairs_csv(str(path))


def test_main_writes_a_model_that_the_service_can_load(tmp_path, monkeypatch):
    predicted, actual = _synthetic(job.MIN_PAIRS + 10)
    csv_path = _write_csv(tmp_path, list(zip(predicted, actual)))
    out = tmp_path / "correction.json"
    assert job.main(["--pairs", csv_path, "--out", str(out)]) == 0

    saved = json.loads(out.read_text())
    assert saved["n_pairs"] == job.MIN_PAIRS + 10
    assert "fitted_at" in saved

    monkeypatch.setitem(gf._correction, "factor", 1.0)
    assert job.load_correction_from_env({"GENERATION_CORRECTION_PATH": str(out)}) is True
    assert gf._correction["factor"] == pytest.approx(saved["factor"])


def test_main_exits_non_zero_for_too_little_data(tmp_path):
    csv_path = _write_csv(tmp_path, [(100, 90)])
    assert job.main(["--pairs", csv_path, "--out", str(tmp_path / "x.json")]) == 2


def test_load_is_a_no_op_without_the_env_var(monkeypatch):
    monkeypatch.setitem(gf._correction, "factor", 1.0)
    assert job.load_correction_from_env({}) is False
    assert gf._correction["factor"] == 1.0


def test_load_ignores_a_missing_or_corrupt_file(tmp_path, monkeypatch):
    monkeypatch.setitem(gf._correction, "factor", 1.0)
    assert job.load_correction_from_env({"GENERATION_CORRECTION_PATH": str(tmp_path / "nope.json")}) is False
    bad = tmp_path / "bad.json"
    bad.write_text("{not json", encoding="utf-8")
    assert job.load_correction_from_env({"GENERATION_CORRECTION_PATH": str(bad)}) is False
    assert gf._correction["factor"] == 1.0
