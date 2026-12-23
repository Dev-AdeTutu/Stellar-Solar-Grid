"""
HTTP endpoints for the per-meter anomaly model (#1398).

POST /anomaly/fit    train (or retrain) one meter's model from its hourly history
POST /anomaly/score  score one new reading; 404 when the meter has no trained model

The backend calls /anomaly/score for each submitted reading and /anomaly/fit
on its weekly retraining run. Scoring is skipped, not guessed, when a meter
has no model yet.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List

from flask import Blueprint, jsonify, request
from prometheus_client import Counter

from anomaly_detection import InsufficientHistoryError, MeterAnomalyDetector

anomaly_bp = Blueprint("anomaly_detection", __name__)

anomaly_requests = Counter(
    "solargrid_anomaly_requests_total",
    "Anomaly endpoint requests by route and outcome",
    ["route", "status"],
)

MAX_FIT_READINGS = 24 * 366
MAX_METER_ID_LENGTH = 128

detector = MeterAnomalyDetector()


def _parse_meter_id(value: Any) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > MAX_METER_ID_LENGTH:
        raise ValueError("meter_id must be a non-empty string of at most 128 characters")
    return value.strip()


def _parse_timestamp(value: Any) -> datetime:
    if not isinstance(value, str):
        raise ValueError("timestamp must be an ISO 8601 string")
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as err:
        raise ValueError("timestamp must be an ISO 8601 string") from err


def _parse_value(value: Any) -> float:
    if not isinstance(value, (int, float)) or isinstance(value, bool) or value != value or value < 0:
        raise ValueError("value must be a non-negative number")
    return float(value)


def _parse_readings(body: Dict) -> List[tuple]:
    readings = body.get("readings")
    if not isinstance(readings, list) or not readings:
        raise ValueError("readings must be a non-empty list")
    if len(readings) > MAX_FIT_READINGS:
        raise ValueError(f"readings may contain at most {MAX_FIT_READINGS} entries")
    parsed = []
    for item in readings:
        if not isinstance(item, dict):
            raise ValueError("each reading must be an object with timestamp and value")
        parsed.append((_parse_timestamp(item.get("timestamp")), _parse_value(item.get("value"))))
    return parsed


@anomaly_bp.route("/anomaly/fit", methods=["POST"])
def anomaly_fit():
    body = request.get_json(silent=True) or {}
    try:
        meter_id = _parse_meter_id(body.get("meter_id"))
        readings = _parse_readings(body)
    except ValueError as err:
        anomaly_requests.labels(route="fit", status="bad_request").inc()
        return jsonify({"error": str(err)}), 400

    timestamps = [t for t, _ in readings]
    values = [v for _, v in readings]
    try:
        detector.fit(meter_id, timestamps, values)
    except InsufficientHistoryError as err:
        anomaly_requests.labels(route="fit", status="insufficient_history").inc()
        return jsonify({"error": str(err), "code": "INSUFFICIENT_HISTORY"}), 422

    anomaly_requests.labels(route="fit", status="ok").inc()
    return jsonify({"meter_id": meter_id, "trained": True, "readings": len(readings)})


@anomaly_bp.route("/anomaly/score", methods=["POST"])
def anomaly_score():
    body = request.get_json(silent=True) or {}
    try:
        meter_id = _parse_meter_id(body.get("meter_id"))
        timestamp = _parse_timestamp(body.get("timestamp"))
        value = _parse_value(body.get("value"))
    except ValueError as err:
        anomaly_requests.labels(route="score", status="bad_request").inc()
        return jsonify({"error": str(err)}), 400

    result = detector.score(meter_id, timestamp, value)
    if result is None:
        anomaly_requests.labels(route="score", status="no_model").inc()
        return jsonify({"error": "meter has no trained anomaly model", "code": "NO_MODEL"}), 404

    anomaly_requests.labels(route="score", status="ok").inc()
    return jsonify({
        "meter_id": result.meter_id,
        "is_anomaly": result.is_anomaly,
        "anomaly_score": result.anomaly_score,
        "expected_range": list(result.expected_range),
        "threshold": result.threshold,
    })
