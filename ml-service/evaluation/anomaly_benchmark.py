"""
Labelled fault benchmark for the per-meter anomaly detector (#1398).

IMPORTANT: the data here is SYNTHETIC. The repo has no real meter history or
labelled fault records. Each meter has a seeded daily-and-weekly load profile
with multiplicative noise. Faults are injected at known hours, so every hour
has a ground-truth label. The result says how the detector behaves on these
injected faults. It does not show field performance.

Protocol, fixed before the run:
  - 40 meters, each with 60 days of hourly readings.
  - Days 1-30 are clean training history for each meter.
  - Days 31-60 are the test window. In that window, 3-hour fault episodes are
    injected at random starts. About 1 in 40 hours is faulty. Multipliers are
    drawn from {1.5, 2, 3, 5, 10}, so the subtle ones are included.
  - An hour is predicted faulty when the detector flags it.
  - Targets: precision >= 0.80 and recall >= 0.70.

Usage (from ml-service/):  python evaluation/anomaly_benchmark.py
"""

from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timedelta

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "src"))

from anomaly_detection import MeterAnomalyDetector  # noqa: E402

METERS = 40
TRAIN_DAYS = 30
TEST_DAYS = 30
EPISODE_HOURS = 3
FAULT_START_RATE = 1.0 / 40.0
MULTIPLIERS = (1.5, 2.0, 3.0, 5.0, 10.0)
TARGET_PRECISION = 0.80
TARGET_RECALL = 0.70
START = datetime(2026, 1, 1)


def meter_profile(rng: np.random.Generator, hours: int):
    base = rng.uniform(0.6, 2.0)
    evening = rng.uniform(0.3, 1.0)
    weekend = rng.uniform(0.0, 0.3)
    stamps, values = [], []
    for h in range(hours):
        t = START + timedelta(hours=h)
        daily = base + evening * np.exp(-((t.hour - 19) ** 2) / 8.0) + 0.3 * np.sin(2 * np.pi * (t.hour - 7) / 24)
        weekly = 1.0 + (weekend if t.weekday() >= 5 else 0.0)
        noise = rng.normal(1.0, 0.06)
        stamps.append(t)
        values.append(max(0.05, float(daily * weekly * noise)))
    return stamps, values


def inject_faults(rng: np.random.Generator, values):
    labels = np.zeros(len(values), dtype=bool)
    out = list(values)
    for h in range(len(values)):
        if labels[h] or rng.random() >= FAULT_START_RATE:
            continue
        mult = float(rng.choice(MULTIPLIERS))
        for k in range(EPISODE_HOURS):
            if h + k < len(values):
                out[h + k] = out[h + k] * mult
                labels[h + k] = True
    return out, labels


VALIDATION_SEED = 11
TEST_SEED = 7
THRESHOLD_CANDIDATES = tuple(round(0.5 + 0.05 * i, 2) for i in range(9))  # 0.50 .. 0.90


def collect_scores(seed: int):
    """Score every test hour once. Returns (scores, labels) as arrays."""
    rng = np.random.default_rng(seed)
    detector = MeterAnomalyDetector(threshold=0.7, random_state=seed)
    scores, labels = [], []
    for m in range(METERS):
        stamps, values = meter_profile(rng, (TRAIN_DAYS + TEST_DAYS) * 24)
        train_n = TRAIN_DAYS * 24
        detector.fit(f"meter-{m}", stamps[:train_n], values[:train_n])
        test_values, test_labels = inject_faults(rng, values[train_n:])
        for t, v, label in zip(stamps[train_n:], test_values, test_labels):
            result = detector.score(f"meter-{m}", t, v)
            scores.append(result.anomaly_score if result else 0.0)
            labels.append(bool(label))
    return np.array(scores), np.array(labels)


def confusion(scores, labels, threshold: float):
    flagged = scores >= threshold
    tp = int((flagged & labels).sum())
    fp = int((flagged & ~labels).sum())
    fn = int((~flagged & labels).sum())
    tn = int((~flagged & ~labels).sum())
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    return {"threshold": threshold, "tp": tp, "fp": fp, "fn": fn, "tn": tn,
            "precision": round(precision, 4), "recall": round(recall, 4)}


def select_threshold(val_scores, val_labels) -> float:
    """Highest-recall candidate whose validation precision meets the target. Uses validation only."""
    eligible = [confusion(val_scores, val_labels, th) for th in THRESHOLD_CANDIDATES]
    eligible = [c for c in eligible if c["precision"] >= TARGET_PRECISION]
    if not eligible:
        return 0.7
    return max(eligible, key=lambda c: (c["recall"], c["precision"]))["threshold"]


def run():
    val_scores, val_labels = collect_scores(VALIDATION_SEED)
    chosen = select_threshold(val_scores, val_labels)
    test_scores, test_labels = collect_scores(TEST_SEED)
    at_chosen = confusion(test_scores, test_labels, chosen)
    at_default = confusion(test_scores, test_labels, 0.7)
    return {
        "test": {
            "threshold_chosen_on_validation": chosen,
            "result": at_chosen,
            "faulty_hours": at_chosen["tp"] + at_chosen["fn"],
            "test_hours": len(test_labels),
        },
        "spec_default_threshold_0_7": at_default,
        "validation": {
            "seed": VALIDATION_SEED,
            "at_chosen": confusion(val_scores, val_labels, chosen),
            "curve": [confusion(val_scores, val_labels, th) for th in THRESHOLD_CANDIDATES],
        },
        "meets_target_at_chosen": at_chosen["precision"] >= TARGET_PRECISION and at_chosen["recall"] >= TARGET_RECALL,
        "targets": {"precision": TARGET_PRECISION, "recall": TARGET_RECALL},
        "test_seed": TEST_SEED,
        "data": "synthetic, seeded; see module docstring",
    }


if __name__ == "__main__":
    result = run()
    out = os.path.join(HERE, "anomaly_benchmark_results.json")
    with open(out, "w", encoding="utf-8") as handle:
        json.dump(result, handle, indent=2)
    print(json.dumps(result, indent=2))
