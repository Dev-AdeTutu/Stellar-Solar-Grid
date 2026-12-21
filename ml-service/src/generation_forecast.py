"""
Solar generation forecast endpoint (#1397).

POST /forecast/generation
    {"lat": -90..90, "lng": -180..180, "panel_capacity_w": >0,
     "horizon_h": 1..48 (default 24)}
    -> {"hours": [{"hour", "predicted_wh", "p10", "p90"}, ...]}

Physical model, per hour:
    clear-sky GHI   Haurwitz model from solar elevation
    GHI             clear-sky GHI * (1 - 0.75 * (cloud/100)^3.4)   (Kasten-Czeplak)
    generation_wh   GHI / 1000 * panel_capacity_w * performance_ratio * 1 h
                    (1000 W/m2 is the standard test irradiance, so the rated
                    capacity is scaled by the irradiance ratio)

Limits, stated plainly:
  * OpenWeatherMap's free forecast API has cloud cover, not irradiance. GHI is
    therefore estimated from cloud cover, not read from a solar service.
  * The ridge correction factor is fitted by fit_correction() from historical
    (predicted, actual) pairs. The endpoint uses factor 1.0 until a fitted factor
    is loaded, so MAPE targets are not met by this module alone.
  * p10/p90 come from the relative residual of the fit. Without a fit, a 20%
    relative spread is used.
  * Returns 503 when OWM_API_KEY is not set.
"""
from __future__ import annotations

import math
import os
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional, Sequence

import numpy as np
import requests
from flask import Blueprint, jsonify, request
from prometheus_client import Counter

STANDARD_IRRADIANCE_W_M2 = 1000.0
DEFAULT_PERFORMANCE_RATIO = 0.80
DEFAULT_RELATIVE_SPREAD = 0.20
Z_P10_P90 = 1.2816
MAX_HORIZON_H = 48
MAX_CAPACITY_W = 10_000_000.0
OWM_FORECAST_URL = "https://api.openweathermap.org/data/2.5/forecast"

generation_forecast_requests = Counter(
    "solargrid_generation_forecast_requests_total",
    "Solar generation forecast requests by outcome",
    ["status"],
)

generation_bp = Blueprint("generation_forecast", __name__)


def clear_sky_ghi(lat: float, when: datetime) -> float:
    """Clear-sky GHI in W/m2 from the Haurwitz model. Zero when the sun is below the horizon."""
    # `when` is already local solar time (see local_solar_time), so its UTC fields are solar fields.
    when = when.astimezone(timezone.utc)
    day_of_year = when.timetuple().tm_yday
    declination = math.radians(23.45) * math.sin(math.radians(360.0 / 365.0 * (284 + day_of_year)))
    solar_hour = when.hour + when.minute / 60.0 + when.second / 3600.0
    hour_angle = math.radians(15.0 * (solar_hour - 12.0))
    phi = math.radians(lat)
    sin_elevation = math.sin(phi) * math.sin(declination) + math.cos(phi) * math.cos(declination) * math.cos(hour_angle)
    if sin_elevation <= 0.0:
        return 0.0
    return 1098.0 * sin_elevation * math.exp(-0.057 / sin_elevation)


def local_solar_time(when: datetime, lng: float) -> datetime:
    """Shift UTC to local solar time (about 4 minutes per degree of longitude)."""
    return when.astimezone(timezone.utc) + timedelta(hours=lng / 15.0)


def ghi_from_cloud_cover(clear_sky: float, cloud_cover_pct: float) -> float:
    cloud = min(100.0, max(0.0, cloud_cover_pct)) / 100.0
    return clear_sky * (1.0 - 0.75 * cloud ** 3.4)


def generation_wh(ghi_w_m2: float, capacity_w: float, performance_ratio: float = DEFAULT_PERFORMANCE_RATIO) -> float:
    """Energy for one hour at the given irradiance."""
    return max(0.0, ghi_w_m2) / STANDARD_IRRADIANCE_W_M2 * capacity_w * performance_ratio


def fit_correction(predicted: Sequence[float], actual: Sequence[float], alpha: float = 1.0) -> Dict[str, float]:
    """
    Ridge fit of actual ~ factor * predicted (no intercept, one feature).

    factor = sum(p*a) / (sum(p*p) + alpha). Also returns the relative residual
    spread (std of (actual - factor*predicted) / actual), used for p10/p90.
    """
    p = np.asarray(predicted, dtype=float)
    a = np.asarray(actual, dtype=float)
    if p.size == 0 or p.size != a.size:
        raise ValueError("predicted and actual must be non-empty and the same length")
    factor = float(np.sum(p * a) / (np.sum(p * p) + alpha))
    residual = a - factor * p
    usable = a > 0
    if not np.any(usable):
        spread = DEFAULT_RELATIVE_SPREAD
    else:
        spread = float(np.std(residual[usable] / a[usable]))
    return {"factor": factor, "relative_spread": spread}


_correction: Dict[str, float] = {"factor": 1.0, "relative_spread": DEFAULT_RELATIVE_SPREAD}


def load_correction(model: Dict[str, float]) -> None:
    _correction.update({"factor": float(model["factor"]), "relative_spread": float(model["relative_spread"])})


def quantile_band(value: float, spread: float) -> Dict[str, float]:
    low = max(0.0, value * (1.0 - Z_P10_P90 * spread))
    high = value * (1.0 + Z_P10_P90 * spread)
    return {"p10": low, "p90": high}


def fetch_hourly_cloud_cover(lat: float, lng: float, start: datetime, hours: int, api_key: str) -> List[Dict]:
    """
    OpenWeatherMap 3-hourly forecast, expanded to hourly by holding each 3-hour cloud value.
    Raises requests.RequestException on upstream failure.
    """
    response = requests.get(
        OWM_FORECAST_URL,
        params={"lat": lat, "lon": lng, "appid": api_key, "units": "metric"},
        timeout=10,
    )
    response.raise_for_status()
    entries = response.json().get("list", [])
    points = []
    for entry in entries:
        ts = datetime.fromtimestamp(int(entry["dt"]), tz=timezone.utc)
        cloud = float(entry.get("clouds", {}).get("all", 0))
        for step in range(3):
            points.append({"time": ts + timedelta(hours=step), "cloud": cloud})
    end = start + timedelta(hours=hours)
    return [p for p in points if start <= p["time"] < end]


def build_forecast(lat: float, lng: float, capacity_w: float, horizon_h: int, cloud_points: List[Dict]) -> List[Dict]:
    rows = []
    for point in sorted(cloud_points, key=lambda p: p["time"])[:horizon_h]:
        clear = clear_sky_ghi(lat, local_solar_time(point["time"], lng))
        ghi = ghi_from_cloud_cover(clear, point["cloud"])
        raw = generation_wh(ghi, capacity_w)
        predicted = raw * _correction["factor"]
        band = quantile_band(predicted, _correction["relative_spread"])
        rows.append({
            "hour": point["time"].isoformat().replace("+00:00", "Z"),
            "predicted_wh": round(predicted, 2),
            "p10": round(band["p10"], 2),
            "p90": round(band["p90"], 2),
        })
    return rows


def _parse_body(body: Dict) -> Dict:
    lat = body.get("lat")
    lng = body.get("lng")
    capacity = body.get("panel_capacity_w")
    horizon = body.get("horizon_h", 24)
    if not isinstance(lat, (int, float)) or isinstance(lat, bool) or not -90 <= lat <= 90:
        raise ValueError("lat must be a number from -90 to 90")
    if not isinstance(lng, (int, float)) or isinstance(lng, bool) or not -180 <= lng <= 180:
        raise ValueError("lng must be a number from -180 to 180")
    if not isinstance(capacity, (int, float)) or isinstance(capacity, bool) or not 0 < capacity <= MAX_CAPACITY_W:
        raise ValueError(f"panel_capacity_w must be above 0 and at most {int(MAX_CAPACITY_W)}")
    if not isinstance(horizon, int) or isinstance(horizon, bool) or not 1 <= horizon <= MAX_HORIZON_H:
        raise ValueError(f"horizon_h must be an integer from 1 to {MAX_HORIZON_H}")
    return {"lat": float(lat), "lng": float(lng), "capacity": float(capacity), "horizon": horizon}


@generation_bp.route("/forecast/generation", methods=["POST"])
def generation_forecast():
    try:
        params = _parse_body(request.get_json(silent=True) or {})
    except ValueError as err:
        generation_forecast_requests.labels(status="bad_request").inc()
        return jsonify({"error": str(err)}), 400

    api_key = os.environ.get("OWM_API_KEY", "")
    if not api_key:
        generation_forecast_requests.labels(status="unavailable").inc()
        return jsonify({"error": "Solar generation forecast is unavailable: OWM_API_KEY is not set"}), 503

    start = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    try:
        cloud_points = fetch_hourly_cloud_cover(params["lat"], params["lng"], start, params["horizon"], api_key)
    except requests.RequestException:
        generation_forecast_requests.labels(status="upstream_error").inc()
        return jsonify({"error": "Weather provider request failed; try again later"}), 502

    generation_forecast_requests.labels(status="ok").inc()
    return jsonify({"hours": build_forecast(params["lat"], params["lng"], params["capacity"], params["horizon"], cloud_points)})
