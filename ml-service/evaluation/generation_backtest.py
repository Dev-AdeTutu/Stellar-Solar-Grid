"""
Backtest of the solar generation model on real archived weather (#1397).

Data: hourly shortwave radiation (GHI) and cloud cover from the Open-Meteo
historical archive (ERA5 reanalysis), saved in evaluation/data/.

This measures how well the endpoint's model (clear-sky GHI reduced by cloud
cover, then the physical generation formula, then the fitted correction)
reproduces the GHI that was observed. It does NOT compare against metered panel
output: no metered generation data exists in this repo. The "actual" series is
generation_wh applied to observed GHI, with the same capacity and performance
ratio the endpoint uses.

Settings, fixed before the run:
  - capacity 5000 W per site, performance ratio 0.80 (module defaults)
  - fit window: 2026-08-01 .. 2026-10-14 (75 days), used only for the correction
  - held-out test window: 2026-10-15 .. 2026-11-13 (30 days)
  - primary metric: MAPE of hourly generation over daylight hours in the test
    window, counting only hours whose actual energy is at least 5% of the
    nameplate energy for one hour (250 Wh at 5000 W)
  - the model gets observed cloud cover as input. Production gets an OWM
    forecast, so production accuracy is expected to be lower.

Usage (from ml-service/):  python evaluation/generation_backtest.py
"""

from __future__ import annotations

import csv
import json
import os
import sys
from datetime import datetime, timezone
from typing import Dict, List, Optional, Sequence, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "src"))

import generation_forecast as gf  # noqa: E402

CAPACITY_W = 5000.0
MIN_ACTUAL_FRACTION = 0.05
FIT_END = datetime(2026, 10, 15, tzinfo=timezone.utc)
TEST_END = datetime(2026, 11, 14, tzinfo=timezone.utc)
TEST_START = FIT_END

SITES = {
    "lagos": (6.45, 3.39),
    "nairobi": (-1.29, 36.82),
    "johannesburg": (-26.20, 28.04),
}


def read_site(path: str) -> List[Dict]:
    rows = []
    with open(path, newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            rows.append({
                "time": datetime.strptime(row["time_utc"], "%Y-%m-%dT%H:%M").replace(tzinfo=timezone.utc),
                "ghi": float(row["ghi_w_m2"]),
                "cloud": float(row["cloud_cover_pct"]),
            })
    return rows


def model_raw_wh(lat: float, lng: float, when: datetime, cloud: float) -> float:
    """The endpoint's uncorrected hourly generation for one timestamp."""
    clear = gf.clear_sky_ghi(lat, gf.local_solar_time(when, lng))
    return gf.generation_wh(gf.ghi_from_cloud_cover(clear, cloud), CAPACITY_W)


def actual_wh(ghi: float) -> float:
    return gf.generation_wh(ghi, CAPACITY_W)


def mape(pairs: Sequence[Tuple[float, float]]) -> Optional[float]:
    errors = [abs(p - a) / a for p, a in pairs if a > 0]
    return 100.0 * sum(errors) / len(errors) if errors else None


def run_site(lat: float, lng: float, rows: List[Dict]) -> Dict:
    min_actual = MIN_ACTUAL_FRACTION * CAPACITY_W * gf.DEFAULT_PERFORMANCE_RATIO
    fit_pred, fit_act = [], []
    test = []
    for r in rows:
        raw = model_raw_wh(lat, lng, r["time"], r["cloud"])
        act = actual_wh(r["ghi"])
        if r["time"] < FIT_END:
            fit_pred.append(raw)
            fit_act.append(act)
        elif r["time"] < TEST_END:
            test.append((r["time"], raw, act))

    model = gf.fit_correction(fit_pred, fit_act)
    factor = model["factor"]
    spread = model["relative_spread"]

    hourly_raw, hourly_corrected, daily = [], [], {}
    inside_band = 0
    counted = 0
    for when, raw, act in test:
        corrected = raw * factor
        if act >= min_actual:
            hourly_raw.append((raw, act))
            hourly_corrected.append((corrected, act))
            band = gf.quantile_band(corrected, spread)
            counted += 1
            if band["p10"] <= act <= band["p90"]:
                inside_band += 1
        day = when.date().isoformat()
        acc = daily.setdefault(day, [0.0, 0.0])
        acc[0] += corrected
        acc[1] += act

    daily_pairs = [(p, a) for p, a in daily.values()]
    return {
        "fit_pairs": len(fit_pred),
        "test_hours": len(test),
        "correction_factor": round(factor, 4),
        "relative_spread": round(spread, 4),
        "hourly_mape_uncorrected_pct": round(mape(hourly_raw), 2) if hourly_raw else None,
        "hourly_mape_corrected_pct": round(mape(hourly_corrected), 2) if hourly_corrected else None,
        "daily_energy_mape_corrected_pct": round(mape(daily_pairs), 2) if daily_pairs else None,
        "p10_p90_coverage_pct": round(100.0 * inside_band / counted, 1) if counted else None,
        "counted_hours": counted,
    }


def main() -> int:
    data_dir = os.path.join(HERE, "data")
    results = {}
    all_corrected, all_raw = [], []
    for name, (lat, lng) in SITES.items():
        rows = read_site(os.path.join(data_dir, f"{name}_2026-08-01_2026-12-10.csv"))
        results[name] = run_site(lat, lng, rows)
    # Pool all sites for the primary number.
    pooled_raw, pooled_corrected = [], []
    for name, (lat, lng) in SITES.items():
        rows = read_site(os.path.join(data_dir, f"{name}_2026-08-01_2026-12-10.csv"))
        fit_pred, fit_act, test = [], [], []
        for r in rows:
            raw = model_raw_wh(lat, lng, r["time"], r["cloud"])
            act = actual_wh(r["ghi"])
            if r["time"] < FIT_END:
                fit_pred.append(raw)
                fit_act.append(act)
            elif r["time"] < TEST_END:
                test.append((raw, act))
        factor = gf.fit_correction(fit_pred, fit_act)["factor"]
        min_actual = MIN_ACTUAL_FRACTION * CAPACITY_W * gf.DEFAULT_PERFORMANCE_RATIO
        for raw, act in test:
            if act >= min_actual:
                pooled_raw.append((raw, act))
                pooled_corrected.append((raw * factor, act))
    summary = {
        "sites": results,
        "pooled_hourly_mape_corrected_pct": round(mape(pooled_corrected), 2),
        "pooled_hourly_mape_uncorrected_pct": round(mape(pooled_raw), 2),
        "target_pct": 20.0,
        "meets_target": mape(pooled_corrected) < 20.0,
        "settings": {
            "capacity_w": CAPACITY_W,
            "performance_ratio": gf.DEFAULT_PERFORMANCE_RATIO,
            "min_actual_fraction": MIN_ACTUAL_FRACTION,
            "fit_window": "2026-08-01..2026-10-14",
            "test_window": "2026-10-15..2026-11-13",
        },
    }
    out = os.path.join(HERE, "generation_backtest_results.json")
    with open(out, "w", encoding="utf-8") as handle:
        json.dump(summary, handle, indent=2)
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
