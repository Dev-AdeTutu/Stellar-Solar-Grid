"""
Fit and load the generation correction factor (#1397).

The job reads hourly pairs of predicted and actual generation (CSV columns
`predicted_wh` and `actual_wh`), fits the ridge correction with
generation_forecast.fit_correction, and writes it to a JSON file. The forecast
service loads that file at startup when GENERATION_CORRECTION_PATH is set.

Usage:
    python generation_correction_job.py --pairs history.csv --out correction.json
"""

from __future__ import annotations

import argparse
import csv
import json
import logging
import os
from datetime import datetime, timezone
from typing import Dict, List, Optional, Tuple

from generation_forecast import fit_correction, load_correction

logger = logging.getLogger(__name__)

MIN_PAIRS = 168  # seven days of hourly readings


def read_pairs_csv(path: str) -> Tuple[List[float], List[float]]:
    predicted: List[float] = []
    actual: List[float] = []
    with open(path, newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        if not reader.fieldnames or not {"predicted_wh", "actual_wh"} <= set(reader.fieldnames):
            raise ValueError("CSV must have predicted_wh and actual_wh columns")
        for line_no, row in enumerate(reader, start=2):
            try:
                p = float(row["predicted_wh"])
                a = float(row["actual_wh"])
            except (TypeError, ValueError) as err:
                raise ValueError(f"line {line_no}: predicted_wh and actual_wh must be numbers") from err
            if p < 0 or a < 0 or p != p or a != a:
                raise ValueError(f"line {line_no}: values must be non-negative numbers")
            predicted.append(p)
            actual.append(a)
    return predicted, actual


def fit_from_pairs(predicted: List[float], actual: List[float]) -> Dict[str, float]:
    if len(predicted) < MIN_PAIRS:
        raise ValueError(f"need at least {MIN_PAIRS} hourly pairs (seven days), got {len(predicted)}")
    return fit_correction(predicted, actual)


def save_model(model: Dict[str, float], path: str, n_pairs: int, now: Optional[datetime] = None) -> Dict:
    payload = {
        "factor": float(model["factor"]),
        "relative_spread": float(model["relative_spread"]),
        "n_pairs": n_pairs,
        "fitted_at": (now or datetime.now(timezone.utc)).isoformat(),
    }
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=2)
    os.replace(tmp, path)
    return payload


def load_model_file(path: str) -> Optional[Dict[str, float]]:
    """Read a saved model. Returns None when the file is missing or invalid."""
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
        factor = float(data["factor"])
        spread = float(data["relative_spread"])
    except (OSError, ValueError, KeyError, TypeError) as err:
        logger.warning("Generation correction model not loaded from %s: %s", path, err)
        return None
    if factor != factor or spread != spread or spread < 0:
        logger.warning("Generation correction model at %s has invalid values", path)
        return None
    return {"factor": factor, "relative_spread": spread}


def load_correction_from_env(env: Optional[Dict[str, str]] = None) -> bool:
    """Load the saved correction when GENERATION_CORRECTION_PATH is set. Returns True when loaded."""
    path = (env if env is not None else os.environ).get("GENERATION_CORRECTION_PATH", "").strip()
    if not path:
        return False
    model = load_model_file(path)
    if model is None:
        return False
    load_correction(model)
    return True


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Fit the solar generation correction factor (#1397).")
    parser.add_argument("--pairs", required=True, help="CSV with predicted_wh and actual_wh columns")
    parser.add_argument("--out", required=True, help="Path to write the model JSON")
    args = parser.parse_args(argv)
    try:
        predicted, actual = read_pairs_csv(args.pairs)
        model = fit_from_pairs(predicted, actual)
    except ValueError as err:
        print(f"error: {err}")
        return 2
    saved = save_model(model, args.out, n_pairs=len(predicted))
    print(json.dumps(saved, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
