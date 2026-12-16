import json

import joblib
import numpy as np
import pandas as pd
from fastapi.testclient import TestClient

from api.main import app
from src.features import FEATURE_COLUMNS, engineer_features, engineer_single_features
from src.ingest import apply_peru_cutout
from src.train import MODELS_DIR, compute_psi_drift


def test_model_artifacts_exist_and_load():
    required = ["scaler.joblib", "kmeans.joblib", "isoforest.joblib", "metadata.json"]
    for filename in required:
        path = MODELS_DIR / filename
        assert path.exists(), f"Missing artifact: {path}"

    scaler = joblib.load(MODELS_DIR / "scaler.joblib")
    kmeans = joblib.load(MODELS_DIR / "kmeans.joblib")
    isoforest = joblib.load(MODELS_DIR / "isoforest.joblib")
    with open(MODELS_DIR / "metadata.json", "r", encoding="utf-8") as f:
        metadata = json.load(f)

    assert scaler is not None
    assert kmeans is not None
    assert isoforest is not None
    assert "cluster_names" in metadata
    assert "silhouette_score" in metadata


def test_health_endpoint():
    with TestClient(app) as client:
        resp = client.get("/health")
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "ok"
        assert body["model_loaded"] is True
        assert isinstance(body["metadata"], dict)


def test_predict_normal_and_anomaly():
    with TestClient(app) as client:
        normal_resp = client.post(
            "/predict",
            json={"baro_altitude": 10500, "velocity": 230, "vertical_rate": 0},
        )
        assert normal_resp.status_code == 200
        assert normal_resp.json()["verdict"] == "NORMAL"

        anomaly_resp = client.post(
            "/predict",
            json={"baro_altitude": 400, "velocity": 340, "vertical_rate": -35},
        )
        assert anomaly_resp.status_code == 200
        assert anomaly_resp.json()["verdict"] == "ANOMALY"


def test_features_and_psi_no_nan_or_inf():
    warmup_df = pd.DataFrame(
        {
            "baro_altitude": np.linspace(500.0, 12000.0, 60),
            "velocity": np.linspace(80.0, 260.0, 60),
            "vertical_rate": np.linspace(-10.0, 10.0, 60),
            "region_scope": ["andean"] * 60,
        }
    )
    feat_warmup = engineer_features(warmup_df)
    values = feat_warmup[FEATURE_COLUMNS].to_numpy(dtype=float)
    assert np.all(np.isfinite(values))
    assert compute_psi_drift(feat_warmup) == 0.0

    rng = np.random.default_rng(42)
    stable_df = pd.DataFrame(
        {
            "baro_altitude": rng.normal(9500.0, 1500.0, 140).clip(300.0, 13000.0),
            "velocity": rng.normal(220.0, 30.0, 140).clip(60.0, 300.0),
            "vertical_rate": rng.normal(0.0, 3.0, 140),
            "region_scope": ["andean"] * 140,
        }
    )
    psi_stable = compute_psi_drift(engineer_features(stable_df))
    assert np.isfinite(psi_stable)
    assert psi_stable >= 0.0

    single_df = engineer_single_features(baro_altitude=10.0, velocity=150.0, vertical_rate=-5.0)
    assert np.all(np.isfinite(single_df.to_numpy(dtype=float)))


def test_peru_cutout_excludes_ecuador():
    df = pd.DataFrame(
        [
            {"callsign": "LIMA1", "latitude": -12.02, "longitude": -77.11},
            {"callsign": "QUITO1", "latitude": -0.22, "longitude": -78.51},
            {"callsign": "GUAYA1", "latitude": -2.15, "longitude": -79.88},
            {"callsign": "IQUIT1", "latitude": -3.78, "longitude": -73.30},
        ]
    )
    filtered = apply_peru_cutout(df)
    assert set(filtered["callsign"]) == {"LIMA1", "IQUIT1"}
