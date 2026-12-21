import os
import sys
from datetime import datetime, timezone

import pytest
from flask import Flask

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import generation_forecast as gf  # noqa: E402


@pytest.fixture
def client(monkeypatch):
    app = Flask(__name__)
    app.register_blueprint(gf.generation_bp)
    gf._correction.update({"factor": 1.0, "relative_spread": gf.DEFAULT_RELATIVE_SPREAD})
    return app.test_client()


def test_clear_sky_is_zero_at_night_and_positive_at_noon():
    night = datetime(2026, 6, 21, 0, 0, tzinfo=timezone.utc)
    noon = datetime(2026, 6, 21, 12, 0, tzinfo=timezone.utc)
    assert gf.clear_sky_ghi(0.0, night) == 0.0
    assert gf.clear_sky_ghi(0.0, noon) > 900


def test_clouds_reduce_irradiance_monotonically():
    clear = 1000.0
    values = [gf.ghi_from_cloud_cover(clear, c) for c in (0, 25, 50, 75, 100)]
    assert values == sorted(values, reverse=True)
    assert gf.ghi_from_cloud_cover(clear, 0) == pytest.approx(1000.0)
    assert gf.ghi_from_cloud_cover(clear, 100) == pytest.approx(250.0)


def test_generation_scales_with_irradiance_and_capacity():
    assert gf.generation_wh(1000.0, 5000.0, 1.0) == pytest.approx(5000.0)
    assert gf.generation_wh(500.0, 5000.0, 0.8) == pytest.approx(2000.0)
    assert gf.generation_wh(-10.0, 5000.0) == 0.0


def test_ridge_fit_recovers_a_known_factor():
    predicted = [100.0, 200.0, 300.0]
    actual = [90.0, 180.0, 270.0]
    fit = gf.fit_correction(predicted, actual, alpha=1e-9)
    assert fit["factor"] == pytest.approx(0.9, rel=1e-6)
    assert fit["relative_spread"] == pytest.approx(0.0, abs=1e-9)


def test_ridge_rejects_mismatched_inputs():
    with pytest.raises(ValueError):
        gf.fit_correction([1.0], [1.0, 2.0])


def test_quantile_band_brackets_the_point_estimate():
    band = gf.quantile_band(1000.0, 0.2)
    assert band["p10"] < 1000.0 < band["p90"]
    assert gf.quantile_band(100.0, 2.0)["p10"] == 0.0


def test_returns_503_when_api_key_missing(client, monkeypatch):
    monkeypatch.delenv("OWM_API_KEY", raising=False)
    res = client.post("/forecast/generation", json={"lat": 6.5, "lng": 3.4, "panel_capacity_w": 5000})
    assert res.status_code == 503
    assert "OWM_API_KEY" in res.get_json()["error"]


@pytest.mark.parametrize(
    "body",
    [
        {"lat": 91, "lng": 0, "panel_capacity_w": 5000},
        {"lat": 0, "lng": 181, "panel_capacity_w": 5000},
        {"lat": 0, "lng": 0, "panel_capacity_w": 0},
        {"lat": 0, "lng": 0, "panel_capacity_w": 5000, "horizon_h": 49},
        {"lat": 0, "lng": 0, "panel_capacity_w": 5000, "horizon_h": 2.5},
        {"lat": True, "lng": 0, "panel_capacity_w": 5000},
    ],
)
def test_rejects_invalid_input(client, monkeypatch, body):
    monkeypatch.setenv("OWM_API_KEY", "test-key")
    res = client.post("/forecast/generation", json=body)
    assert res.status_code == 400


def test_returns_hourly_points_with_quantiles(client, monkeypatch):
    monkeypatch.setenv("OWM_API_KEY", "test-key")
    start = datetime(2026, 6, 21, 12, 0, tzinfo=timezone.utc)
    fake_points = [
        {"time": datetime(2026, 6, 21, 12 + h, 0, tzinfo=timezone.utc), "cloud": 0.0}
        for h in range(3)
    ]
    monkeypatch.setattr(gf, "fetch_hourly_cloud_cover", lambda *a, **k: fake_points)
    res = client.post("/forecast/generation", json={"lat": 0.0, "lng": 0.0, "panel_capacity_w": 5000, "horizon_h": 3})
    assert res.status_code == 200
    hours = res.get_json()["hours"]
    assert len(hours) == 3
    for row in hours:
        assert set(row) == {"hour", "predicted_wh", "p10", "p90"}
        assert row["p10"] <= row["predicted_wh"] <= row["p90"]
    assert hours[0]["hour"].endswith("Z")


def test_upstream_failure_returns_502(client, monkeypatch):
    import requests

    monkeypatch.setenv("OWM_API_KEY", "test-key")

    def boom(*a, **k):
        raise requests.ConnectionError("down")

    monkeypatch.setattr(gf, "fetch_hourly_cloud_cover", boom)
    res = client.post("/forecast/generation", json={"lat": 0, "lng": 0, "panel_capacity_w": 5000})
    assert res.status_code == 502
