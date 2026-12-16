import json
import logging
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict

import joblib
import numpy as np
import optuna
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.ensemble import IsolationForest
from sklearn.metrics import davies_bouldin_score, silhouette_score
from sklearn.preprocessing import StandardScaler
from sqlalchemy import desc, select

from src.db import engine, flight_telemetry, init_db, model_runs
from src.features import FEATURE_COLUMNS, engineer_features
from src.ingest import run_ingest

optuna.logging.set_verbosity(optuna.logging.WARNING)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("train")

MODELS_DIR = Path("models") / "latest"
SILHOUETTE_THRESHOLD = 0.25


def _feature_psi(base: np.ndarray, current: np.ndarray, bins: int = 5, eps: float = 1e-6) -> float:
    """Compute Population Stability Index (PSI) for a single 1D numeric feature using q=5 quantiles."""
    base = base[np.isfinite(base)]
    current = current[np.isfinite(current)]
    if len(base) == 0 or len(current) == 0:
        return 0.0

    quantiles = np.linspace(0.0, 1.0, bins + 1)
    edges = np.unique(np.quantile(base, quantiles))
    if len(edges) < 2:
        return 0.0

    edges[0] = -np.inf
    edges[-1] = np.inf

    base_counts, _ = np.histogram(base, bins=edges)
    curr_counts, _ = np.histogram(current, bins=edges)

    base_pct = (base_counts / max(len(base), 1)) + eps
    curr_pct = (curr_counts / max(len(current), 1)) + eps

    base_pct = base_pct / np.sum(base_pct)
    curr_pct = curr_pct / np.sum(curr_pct)

    psi = float(np.sum((curr_pct - base_pct) * np.log(curr_pct / base_pct)))
    if not np.isfinite(psi):
        return 0.0
    return max(psi, 0.0)


def compute_psi_drift(df: pd.DataFrame) -> float:
    """Compute stable average PSI (q=5, eps=1e-6) on homogeneous scope when >= 100 total samples exist."""
    if len(df) < 100:
        return 0.0

    target_df = df
    if "region_scope" in df.columns and not df["region_scope"].isna().all():
        world_df = df[df["region_scope"] == "world"]
        if len(world_df) >= 100:
            target_df = world_df
        else:
            top_scope = df["region_scope"].value_counts().index[0]
            scoped_df = df[df["region_scope"] == top_scope]
            if len(scoped_df) < 100:
                return 0.0
            target_df = scoped_df

    split_idx = int(len(target_df) * 0.8)
    if split_idx <= 0 or split_idx >= len(target_df):
        return 0.0

    base_df = target_df.iloc[:split_idx]
    curr_df = target_df.iloc[split_idx:]

    psi_vel = _feature_psi(
        base_df["velocity"].to_numpy(dtype=float),
        curr_df["velocity"].to_numpy(dtype=float),
        bins=5,
        eps=1e-6,
    )
    psi_alt = _feature_psi(
        base_df["baro_altitude"].to_numpy(dtype=float),
        curr_df["baro_altitude"].to_numpy(dtype=float),
        bins=5,
        eps=1e-6,
    )
    avg_psi = (psi_vel + psi_alt) / 2.0
    return float(avg_psi) if np.isfinite(avg_psi) else 0.0


def load_training_data(limit: int = 5000) -> pd.DataFrame:
    """Load up to the latest `limit` telemetry rows sorted chronologically."""
    init_db()
    stmt = (
        select(flight_telemetry)
        .order_by(desc(flight_telemetry.c.captured_at), desc(flight_telemetry.c.id))
        .limit(limit)
    )
    with engine.connect() as conn:
        df = pd.read_sql(stmt, conn)

    if df.empty:
        return df

    df = df.sort_values(["captured_at", "id"], ascending=True).reset_index(drop=True)
    return engineer_features(df)


def build_cluster_name_map(kmeans: KMeans, scaler: StandardScaler) -> Dict[str, str]:
    """Map KMeans cluster IDs to semantic flight phases sorted by original baro_altitude."""
    centers_orig = scaler.inverse_transform(kmeans.cluster_centers_)
    alt_idx = FEATURE_COLUMNS.index("baro_altitude")
    sorted_cluster_ids = np.argsort(centers_orig[:, alt_idx]).tolist()

    k = kmeans.n_clusters
    if k == 3:
        labels = ["Low-Altitude / Approach", "Climb / Descent", "Cruising"]
    else:
        labels = [
            "Low-Altitude / Approach",
            "Mid-Altitude / Transition",
            "Standard Cruise",
            "High-Altitude Cruise",
        ]

    return {str(int(cid)): labels[rank] for rank, cid in enumerate(sorted_cluster_ids)}


def train_pipeline() -> Dict[str, Any]:
    """Run full unsupervised training pipeline with Optuna tuning and quality gate."""
    init_db()
    df = load_training_data(limit=5000)

    if len(df) < 50:
        logger.info("Found %d telemetry rows (< 50). Triggering real Andean ingest.", len(df))
        run_ingest(force_bootstrap=True)
        df = load_training_data(limit=5000)

    if len(df) < 10:
        raise RuntimeError(f"Insufficient telemetry data for training: {len(df)} rows.")

    psi_drift = compute_psi_drift(df)
    X_raw = df[FEATURE_COLUMNS].to_numpy(dtype=float)

    scaler = StandardScaler()
    X_scaled = scaler.fit_transform(X_raw)

    # Study 1: KMeans
    def kmeans_objective(trial: optuna.Trial) -> float:
        k = trial.suggest_categorical("k", [3, 4])
        model = KMeans(n_clusters=k, random_state=42, n_init=10)
        labels = model.fit_predict(X_scaled)
        if len(set(labels)) < 2:
            return -1.0
        return float(silhouette_score(X_scaled, labels))

    km_study = optuna.create_study(
        direction="maximize",
        sampler=optuna.samplers.TPESampler(seed=42),
    )
    km_study.optimize(kmeans_objective, n_trials=15)
    best_k = int(km_study.best_params["k"])

    kmeans = KMeans(n_clusters=best_k, random_state=42, n_init=10)
    cluster_labels = kmeans.fit_predict(X_scaled)
    sil_score = float(silhouette_score(X_scaled, cluster_labels))
    db_score = float(davies_bouldin_score(X_scaled, cluster_labels))

    # Study 2: IsolationForest
    def iso_objective(trial: optuna.Trial) -> float:
        n_estimators = trial.suggest_categorical("n_estimators", [100, 150, 200])
        max_samples = trial.suggest_categorical("max_samples", [0.7, 0.85, 1.0])
        contamination = trial.suggest_categorical("contamination", [0.03, 0.06])
        iso = IsolationForest(
            n_estimators=n_estimators,
            max_samples=max_samples,
            contamination=contamination,
            random_state=42,
        )
        preds = iso.fit_predict(X_scaled)
        scores = iso.decision_function(X_scaled)
        inliers = preds == 1
        outliers = preds == -1
        if not np.any(inliers) or not np.any(outliers):
            return 0.0
        separation = (np.mean(scores[inliers]) - np.mean(scores[outliers])) / (np.std(scores) + 1e-6)
        return float(separation)

    iso_study = optuna.create_study(
        direction="maximize",
        sampler=optuna.samplers.TPESampler(seed=42),
    )
    iso_study.optimize(iso_objective, n_trials=15)
    best_iso_params = iso_study.best_params

    isoforest = IsolationForest(
        n_estimators=int(best_iso_params["n_estimators"]),
        max_samples=float(best_iso_params["max_samples"]),
        contamination=float(best_iso_params["contamination"]),
        random_state=42,
    )
    iso_preds = isoforest.fit_predict(X_scaled)
    anomaly_rate = float(np.mean(iso_preds == -1))

    cluster_names = build_cluster_name_map(kmeans, scaler)
    trained_at = datetime.now(timezone.utc)
    model_version = trained_at.strftime("v%Y%m%d_%H%M%S")
    best_params = {
        "kmeans": {"k": best_k},
        "isoforest": {
            "n_estimators": int(best_iso_params["n_estimators"]),
            "max_samples": float(best_iso_params["max_samples"]),
            "contamination": float(best_iso_params["contamination"]),
        },
    }

    status = "APPROVED" if sil_score >= SILHOUETTE_THRESHOLD else "REJECTED"

    metadata_payload: Dict[str, Any] = {
        "model_version": model_version,
        "trained_at": trained_at.isoformat(),
        "n_samples": int(len(df)),
        "silhouette_score": round(sil_score, 6),
        "davies_bouldin": round(db_score, 6),
        "anomaly_rate": round(anomaly_rate, 6),
        "psi_drift": round(psi_drift, 6),
        "cluster_names": cluster_names,
        "best_params": best_params,
        "feature_columns": FEATURE_COLUMNS,
        "status": status,
    }

    if status == "APPROVED":
        MODELS_DIR.mkdir(parents=True, exist_ok=True)
        joblib.dump(scaler, MODELS_DIR / "scaler.joblib")
        joblib.dump(kmeans, MODELS_DIR / "kmeans.joblib")
        joblib.dump(isoforest, MODELS_DIR / "isoforest.joblib")
        with open(MODELS_DIR / "metadata.json", "w", encoding="utf-8") as f:
            json.dump(metadata_payload, f, indent=2)
        logger.info("Model APPROVED and saved to %s (silhouette=%.4f)", MODELS_DIR, sil_score)
    else:
        logger.warning(
            "Model REJECTED by quality gate (silhouette=%.4f < %.2f). Artifacts not overwritten.",
            sil_score,
            SILHOUETTE_THRESHOLD,
        )

    with engine.begin() as conn:
        conn.execute(
            model_runs.insert().values(
                trained_at=trained_at,
                silhouette_score=sil_score,
                davies_bouldin=db_score,
                anomaly_rate=anomaly_rate,
                psi_drift=psi_drift,
                n_samples=int(len(df)),
                best_params_json=json.dumps(best_params),
                status=status,
            )
        )

    return metadata_payload


if __name__ == "__main__":
    result = train_pipeline()
    logger.info("Training complete: %s", json.dumps(result))
