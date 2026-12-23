"""Tests for src/anomaly_service.py (#1398). Synthetic, seeded data only."""

import os
import sys
from datetime import datetime, timedelta

import numpy as np
import pytest
from flask import Flask

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import anomaly_service as svc  # noqa: E402


@pytest.fixture
def client():
    svc.detector = svc.MeterAnomalyDetector()
    app = Flask(__name__)
    app.register_blueprint(svc.anomaly_bp)
    return app.test_client()


def _readings(days, seed=0):
    rng = np.random.default_rng(seed)
    start = datetime(2026, 1, 1)
    out = []
    for h in range(days * 24):
        t = start + timedelta(hours=h)
        value = 2.0 + 1.5 * np.sin(2 * np.pi * t.hour / 24) + rng.normal(0, 0.1)
        out.append({"timestamp": t.isoformat(), "value": max(0.0, float(value))})
    return out


def test_fit_rejects_short_history_with_422(client):
    res = client.post("/anomaly/fit", json={"meter_id": "m1", "readings": _readings(29)})
    assert res.status_code == 422
    assert res.get_json()["code"] == "INSUFFICIENT_HISTORY"


def test_fit_then_score_flags_a_large_spike(client):
    assert client.post("/anomaly/fit", json={"meter_id": "m1", "readings": _readings(30)}).status_code == 200
    normal = client.post("/anomaly/score", json={"meter_id": "m1", "timestamp": "2026-02-10T12:00:00", "value": 3.5})
    spike = client.post("/anomaly/score", json={"meter_id": "m1", "timestamp": "2026-02-10T12:00:00", "value": 90.0})
    assert normal.status_code == 200 and spike.status_code == 200
    assert spike.get_json()["is_anomaly"] is True
    assert spike.get_json()["anomaly_score"] > normal.get_json()["anomaly_score"]


def test_score_without_a_model_returns_404_and_does_not_guess(client):
    res = client.post("/anomaly/score", json={"meter_id": "new", "timestamp": "2026-02-10T12:00:00Z", "value": 5})
    assert res.status_code == 404
    assert res.get_json()["code"] == "NO_MODEL"


@pytest.mark.parametrize("body", [
    {},
    {"meter_id": "", "readings": []},
    {"meter_id": "m", "readings": "nope"},
    {"meter_id": "m", "readings": [{"timestamp": "bad", "value": 1}]},
    {"meter_id": "m", "readings": [{"timestamp": "2026-01-01T00:00:00", "value": -1}]},
    {"meter_id": "m", "readings": [{"timestamp": "2026-01-01T00:00:00", "value": True}]},
])
def test_fit_rejects_malformed_input(client, body):
    assert client.post("/anomaly/fit", json=body).status_code == 400


def test_score_rejects_missing_value(client):
    res = client.post("/anomaly/score", json={"meter_id": "m1", "timestamp": "2026-01-01T00:00:00Z"})
    assert res.status_code == 400


def test_score_rejects_a_non_string_timestamp(client):
    res = client.post("/anomaly/score", json={"meter_id": "m1", "timestamp": 12345, "value": 1})
    assert res.status_code == 400
