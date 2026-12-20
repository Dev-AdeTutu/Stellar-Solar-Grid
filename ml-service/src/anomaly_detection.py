"""
Per-meter Isolation Forest for consumption spike detection (#1398).

Each meter gets its own model, trained on at least MIN_HISTORY_DAYS of hourly
usage. A reading is flagged when its anomaly score reaches the threshold
(ANOMALY_SCORE_THRESHOLD, default 0.7).

Features per reading: consumption, hour of day and day of week. The model
learns each meter's own daily and weekly pattern, not a fleet-wide one.

Known limitation of Isolation Forest: every reading beyond the training range
gets the same saturated score, so the forest alone cannot tell a 2x spike from
a 50x spike. To cover large spikes, the final score is the larger of the forest
score and a range-excess score. The range-excess score is
1 - exp(-excess), where excess is the distance outside the meter's observed
5th-95th percentile range, measured in units of that range's width.

Not included here (see the PR): the backend event write, the
GET /api/meters/:id/anomalies endpoint, weekly retraining, and the labelled
fault set needed to measure precision and recall.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from datetime import datetime
from typing import Dict, Iterable, Optional, Sequence, Tuple

import numpy as np
from sklearn.ensemble import IsolationForest

MIN_HISTORY_DAYS = 30
DEFAULT_THRESHOLD = 0.7


def threshold_from_env(env: Optional[Dict[str, str]] = None) -> float:
    """Read ANOMALY_SCORE_THRESHOLD, falling back to the default when unset or invalid."""
    raw = (env if env is not None else os.environ).get("ANOMALY_SCORE_THRESHOLD")
    try:
        value = float(raw) if raw is not None else DEFAULT_THRESHOLD
    except ValueError:
        return DEFAULT_THRESHOLD
    return value if 0.0 < value <= 1.0 else DEFAULT_THRESHOLD


class InsufficientHistoryError(ValueError):
    """Raised when a meter does not have MIN_HISTORY_DAYS of history to train on."""


@dataclass(frozen=True)
class AnomalyResult:
    meter_id: str
    is_anomaly: bool
    anomaly_score: float
    expected_range: Tuple[float, float]
    threshold: float


def _features(timestamps: Sequence[datetime], values: Sequence[float]) -> np.ndarray:
    rows = [[float(v), t.hour, t.weekday()] for t, v in zip(timestamps, values)]
    return np.asarray(rows, dtype=float)


class MeterAnomalyDetector:
    """Holds one trained IsolationForest and an expected range per meter."""

    def __init__(
        self,
        threshold: Optional[float] = None,
        n_estimators: int = 100,
        random_state: int = 0,
    ) -> None:
        self.threshold = threshold if threshold is not None else threshold_from_env()
        if not 0.0 < self.threshold <= 1.0:
            raise ValueError("threshold must be in (0, 1]")
        self._n_estimators = n_estimators
        self._random_state = random_state
        self._models: Dict[str, IsolationForest] = {}
        self._ranges: Dict[str, Tuple[float, float]] = {}

    @staticmethod
    def has_enough_history(timestamps: Sequence[datetime]) -> bool:
        """True when the readings cover at least MIN_HISTORY_DAYS distinct calendar days."""
        return len({t.date() for t in timestamps}) >= MIN_HISTORY_DAYS

    def fit(
        self,
        meter_id: str,
        timestamps: Sequence[datetime],
        values: Sequence[float],
    ) -> None:
        """Train the meter's model. Raises InsufficientHistoryError if history is too short."""
        if len(timestamps) != len(values):
            raise ValueError("timestamps and values must have the same length")
        if not self.has_enough_history(timestamps):
            raise InsufficientHistoryError(
                f"meter {meter_id} needs at least {MIN_HISTORY_DAYS} days of history"
            )
        X = _features(timestamps, values)
        model = IsolationForest(
            n_estimators=self._n_estimators,
            random_state=self._random_state,
            contamination="auto",
        )
        model.fit(X)
        self._models[meter_id] = model
        low, high = np.percentile(np.asarray(values, dtype=float), [5, 95])
        self._ranges[meter_id] = (float(low), float(high))

    def is_fitted(self, meter_id: str) -> bool:
        return meter_id in self._models

    def score(self, meter_id: str, timestamp: datetime, value: float) -> Optional[AnomalyResult]:
        """
        Score one reading. Returns None when the meter has no trained model,
        so detection is skipped instead of guessed.
        """
        model = self._models.get(meter_id)
        if model is None:
            return None
        X = _features([timestamp], [value])
        # sklearn's score_samples is higher for normal points. Negating it gives
        # the standard Isolation Forest score, where values near 1 are anomalous.
        forest = float(-model.score_samples(X)[0])
        low, high = self._ranges[meter_id]
        width = max(high - low, 1e-9)
        excess = max(0.0, value - high, low - value) / width
        range_score = 1.0 - float(np.exp(-excess))
        anomaly_score = min(1.0, max(0.0, forest, range_score))
        return AnomalyResult(
            meter_id=meter_id,
            is_anomaly=anomaly_score >= self.threshold,
            anomaly_score=round(anomaly_score, 4),
            expected_range=self._ranges[meter_id],
            threshold=self.threshold,
        )

    def fitted_meters(self) -> Iterable[str]:
        return list(self._models)
