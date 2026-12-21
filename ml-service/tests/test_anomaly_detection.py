"""Tests for src/anomaly_detection.py (#1398). Synthetic, seeded data only."""

import os
import sys
from datetime import datetime, timedelta

import numpy as np
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from anomaly_detection import (  # noqa: E402
    DEFAULT_THRESHOLD,
    MIN_HISTORY_DAYS,
    InsufficientHistoryError,
    MeterAnomalyDetector,
    threshold_from_env,
)

START = datetime(2026, 1, 1)


def _history(days: int, seed: int = 0):
    """Hourly readings with a daily cycle and small noise."""
    rng = np.random.default_rng(seed)
    hours = days * 24
    stamps = [START + timedelta(hours=h) for h in range(hours)]
    values = [
        2.0 + 1.5 * np.sin(2 * np.pi * t.hour / 24) + rng.normal(0, 0.1)
        for t in stamps
    ]
    return stamps, [float(v) for v in values]


def test_threshold_defaults_and_validates():
    assert threshold_from_env({}) == DEFAULT_THRESHOLD
    assert threshold_from_env({"ANOMALY_SCORE_THRESHOLD": "0.85"}) == 0.85
    assert threshold_from_env({"ANOMALY_SCORE_THRESHOLD": "banana"}) == DEFAULT_THRESHOLD
    assert threshold_from_env({"ANOMALY_SCORE_THRESHOLD": "7"}) == DEFAULT_THRESHOLD


def test_rejects_a_threshold_outside_the_valid_range():
    with pytest.raises(ValueError):
        MeterAnomalyDetector(threshold=0)


def test_refuses_to_train_on_less_than_30_days():
    stamps, values = _history(MIN_HISTORY_DAYS - 1)
    detector = MeterAnomalyDetector()
    with pytest.raises(InsufficientHistoryError):
        detector.fit("m1", stamps, values)
    assert not detector.is_fitted("m1")


def test_trains_on_exactly_30_days():
    stamps, values = _history(MIN_HISTORY_DAYS)
    detector = MeterAnomalyDetector()
    detector.fit("m1", stamps, values)
    assert detector.is_fitted("m1")


def test_skips_detection_for_an_untrained_meter():
    assert MeterAnomalyDetector().score("unknown", START, 1.0) is None


def test_a_normal_reading_is_not_flagged_and_sits_inside_the_expected_range():
    stamps, values = _history(31)
    detector = MeterAnomalyDetector(threshold=0.7)
    detector.fit("m1", stamps, values)
    normal_t = START + timedelta(days=40, hours=12)
    result = detector.score("m1", normal_t, 2.0 + 1.5 * np.sin(np.pi))
    assert result is not None
    assert result.is_anomaly is False
    low, high = result.expected_range
    assert low <= 2.0 <= high


def test_a_large_spike_is_flagged_with_a_high_score():
    stamps, values = _history(31)
    detector = MeterAnomalyDetector(threshold=0.7)
    detector.fit("m1", stamps, values)
    spike_t = START + timedelta(days=40, hours=3)
    result = detector.score("m1", spike_t, 60.0)
    assert result is not None
    assert result.is_anomaly is True
    assert result.anomaly_score >= 0.7
    assert 0.0 <= result.anomaly_score <= 1.0


def test_models_are_per_meter():
    stamps, values = _history(31)
    detector = MeterAnomalyDetector()
    detector.fit("a", stamps, values)
    assert detector.score("b", START, 1.0) is None
    assert set(detector.fitted_meters()) == {"a"}


def test_training_is_deterministic_for_a_fixed_seed():
    stamps, values = _history(31)
    t = START + timedelta(days=40, hours=3)
    s1 = MeterAnomalyDetector(random_state=7)
    s1.fit("m", stamps, values)
    s2 = MeterAnomalyDetector(random_state=7)
    s2.fit("m", stamps, values)
    assert s1.score("m", t, 9.0).anomaly_score == s2.score("m", t, 9.0).anomaly_score


def test_a_moderate_excursion_below_the_flag_threshold_is_not_flagged():
    stamps, values = _history(31)
    detector = MeterAnomalyDetector(threshold=0.7)
    detector.fit("m1", stamps, values)
    result = detector.score("m1", START + timedelta(days=40, hours=3), 5.0)
    assert result is not None
    assert result.is_anomaly is False


def test_score_grows_with_distance_outside_the_expected_range():
    stamps, values = _history(31)
    detector = MeterAnomalyDetector(threshold=0.7)
    detector.fit("m1", stamps, values)
    t = START + timedelta(days=40, hours=3)
    scores = [detector.score("m1", t, v).anomaly_score for v in (3.5, 10.0, 60.0, 200.0)]
    assert scores == sorted(scores)
    assert scores[-1] > scores[0]


def test_mismatched_inputs_are_rejected():
    stamps, values = _history(31)
    with pytest.raises(ValueError):
        MeterAnomalyDetector().fit("m", stamps, values[:-1])
