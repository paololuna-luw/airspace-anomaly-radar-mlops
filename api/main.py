import json
import logging
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Literal

import joblib
import numpy as np
import pandas as pd
from fastapi import FastAPI, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from sqlalchemy import desc, func, select

from src.db import anomaly_alerts, engine, flight_telemetry, init_db, model_runs
from src.features import FEATURE_COLUMNS, engineer_features, engineer_single_features
from src.ingest import (
    SCOPE_BBOXES,
    OpenSkyFetchError,
    apply_peru_cutout,
    fetch_opensky_flights,
    get_quota_status,
)
from src.train import MODELS_DIR, train_pipeline

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("api")

CACHE_TTL_BY_SCOPE: Dict[str, int] = {
    "peru": 120,   # 2-minute server cache to conserve daily OpenSky credits
    "world": 300,  # 5-minute server cache (caps global max usage < 29% of 4,000 daily quota even 24/7)
    "andean": 120,
}

WORLD_DISPLAY_CAP = 1200

model_state: Dict[str, Any] = {
    "scaler": None,
    "kmeans": None,
    "isoforest": None,
    "metadata": None,
    "loaded": False,
}

radar_cache: Dict[str, Dict[str, Any]] = {
    "peru": {"timestamp": 0.0, "payload": None},
    "world": {"timestamp": 0.0, "payload": None},
    "andean": {"timestamp": 0.0, "payload": None},
}


def load_model_artifacts() -> None:
    """Load model artifacts from models/latest/, training automatically if missing."""
    required_files = [
        MODELS_DIR / "scaler.joblib",
        MODELS_DIR / "kmeans.joblib",
        MODELS_DIR / "isoforest.joblib",
        MODELS_DIR / "metadata.json",
    ]
    if not all(p.exists() for p in required_files):
        logger.info("Model artifacts not found in %s. Running training pipeline...", MODELS_DIR)
        train_pipeline()

    if not all(p.exists() for p in required_files):
        raise RuntimeError("Model artifacts could not be loaded or generated.")

    try:
        model_state["scaler"] = joblib.load(MODELS_DIR / "scaler.joblib")
        model_state["kmeans"] = joblib.load(MODELS_DIR / "kmeans.joblib")
        model_state["isoforest"] = joblib.load(MODELS_DIR / "isoforest.joblib")
    except Exception as exc:
        logger.warning("Artifact reload required due to version mismatch (%s). Retraining...", exc)
        train_pipeline()
        model_state["scaler"] = joblib.load(MODELS_DIR / "scaler.joblib")
        model_state["kmeans"] = joblib.load(MODELS_DIR / "kmeans.joblib")
        model_state["isoforest"] = joblib.load(MODELS_DIR / "isoforest.joblib")
    with open(MODELS_DIR / "metadata.json", "r", encoding="utf-8") as f:
        model_state["metadata"] = json.load(f)
    model_state["loaded"] = True
    logger.info("Loaded model version %s.", model_state["metadata"].get("model_version"))


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Initialize database tables and load ML artifacts on startup."""
    init_db()
    load_model_artifacts()
    yield


app = FastAPI(
    title="Peru & Global Airspace Anomaly Radar API",
    version="1.2.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class PredictRequest(BaseModel):
    baro_altitude: float = Field(..., gt=0, description="Barometric altitude in meters")
    velocity: float = Field(..., ge=0, description="Ground speed in m/s")
    vertical_rate: float = Field(..., description="Vertical rate in m/s")


class PredictResponse(BaseModel):
    flight_phase: str
    anomaly_score: float
    verdict: str


def _ensure_model_loaded() -> None:
    if not model_state["loaded"]:
        load_model_artifacts()


def _score_flights_df(df: pd.DataFrame) -> pd.DataFrame:
    """Vectorized scoring of a flight telemetry DataFrame with KMeans and IsolationForest."""
    if df.empty:
        return pd.DataFrame()

    _ensure_model_loaded()
    df_feat = engineer_features(df).reset_index(drop=True)
    X_scaled = model_state["scaler"].transform(df_feat[FEATURE_COLUMNS].to_numpy(dtype=float))

    clusters = model_state["kmeans"].predict(X_scaled)
    iso_preds = model_state["isoforest"].predict(X_scaled)
    iso_scores = model_state["isoforest"].decision_function(X_scaled)
    cluster_names = model_state["metadata"].get("cluster_names", {})

    pos_source_labels = {0: "ADS-B", 1: "ASTERIX", 2: "MLAT", 3: "FLARM"}
    now_unix = int(time.time())

    geo_alt_series = (
        df_feat["geo_altitude"].fillna(df_feat["baro_altitude"]).astype(float)
        if "geo_altitude" in df_feat.columns
        else df_feat["baro_altitude"].astype(float)
    )
    squawk_series = (
        df_feat["squawk"].where(df_feat["squawk"].notna(), None)
        if "squawk" in df_feat.columns
        else pd.Series([None] * len(df_feat))
    )
    if "position_source" in df_feat.columns:
        source_series = [
            pos_source_labels.get(int(v), "ADS-B") if pd.notna(v) else "ADS-B"
            for v in df_feat["position_source"]
        ]
    else:
        source_series = ["ADS-B"] * len(df_feat)

    if "last_contact" in df_feat.columns:
        contact_age_series = [
            max(0, now_unix - int(v)) if pd.notna(v) else None for v in df_feat["last_contact"]
        ]
    else:
        contact_age_series = [None] * len(df_feat)

    scored = pd.DataFrame(
        {
            "icao24": df_feat["icao24"].astype(str),
            "callsign": df_feat["callsign"].astype(str),
            "origin_country": df_feat["origin_country"].fillna("UNKNOWN").astype(str),
            "longitude": df_feat["longitude"].astype(float),
            "latitude": df_feat["latitude"].astype(float),
            "baro_altitude": df_feat["baro_altitude"].astype(float),
            "geo_altitude": geo_alt_series,
            "velocity": df_feat["velocity"].astype(float),
            "vertical_rate": df_feat["vertical_rate"].astype(float),
            "true_track": df_feat["true_track"].fillna(0.0).astype(float),
            "squawk": squawk_series,
            "telemetry_source": source_series,
            "contact_age_s": contact_age_series,
            "flight_phase": [cluster_names.get(str(int(c)), f"Cluster {int(c)}") for c in clusters],
            "anomaly_score": np.round(iso_scores.astype(float), 6),
            "is_anomaly": (iso_preds == -1),
        }
    )
    scored["verdict"] = np.where(scored["is_anomaly"], "ANOMALY", "NORMAL")
    return scored


def _cap_world_display_flights(scored_df: pd.DataFrame, max_display: int = WORLD_DISPLAY_CAP) -> List[Dict[str, Any]]:
    """Keep top anomalies plus a spatially uniform sample across longitudes for smooth 60fps Leaflet rendering."""
    if scored_df.empty:
        return []
    if len(scored_df) <= max_display:
        return scored_df.to_dict(orient="records")

    anomalies_df = scored_df[scored_df["is_anomaly"]].sort_values("anomaly_score", ascending=True)
    normals_df = scored_df[~scored_df["is_anomaly"]].sort_values("longitude", ascending=True)

    kept_anomalies = anomalies_df.head(min(len(anomalies_df), 120))
    remaining_slots = max(max_display - len(kept_anomalies), 0)

    if remaining_slots > 0 and not normals_df.empty:
        if len(normals_df) > remaining_slots:
            idx = np.linspace(0, len(normals_df) - 1, remaining_slots, dtype=int)
            kept_normals = normals_df.iloc[idx]
        else:
            kept_normals = normals_df
        combined = pd.concat([kept_normals, kept_anomalies], ignore_index=True)
    else:
        combined = kept_anomalies

    return combined.to_dict(orient="records")


def _load_db_fallback_flights(scope: str) -> pd.DataFrame:
    """Load the latest available batch of flights from flight_telemetry for the requested scope."""
    with engine.connect() as conn:
        scoped_ts = conn.execute(
            select(func.max(flight_telemetry.c.captured_at)).where(
                flight_telemetry.c.region_scope == scope
            )
        ).scalar()

        if scoped_ts is not None:
            stmt = select(flight_telemetry).where(
                (flight_telemetry.c.captured_at == scoped_ts)
                & (flight_telemetry.c.region_scope == scope)
            )
            df = pd.read_sql(stmt, conn)
            if not df.empty:
                return df.reset_index(drop=True)

        recent_stmt = (
            select(flight_telemetry)
            .order_by(desc(flight_telemetry.c.captured_at), desc(flight_telemetry.c.id))
            .limit(500)
        )
        df = pd.read_sql(recent_stmt, conn).drop_duplicates(subset=["icao24"])
        if scope == "peru":
            df = apply_peru_cutout(df)

    return df.reset_index(drop=True)


def _record_new_anomalies(scored_df: pd.DataFrame, max_alerts_per_refresh: int = 25) -> None:
    """Persist severe new anomalies to anomaly_alerts, deduplicating icao24 within 10 minutes."""
    if scored_df.empty:
        return
    anomalies_df = (
        scored_df[scored_df["is_anomaly"]]
        .sort_values("anomaly_score", ascending=True)
        .head(max_alerts_per_refresh)
    )
    if anomalies_df.empty:
        return

    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(minutes=10)

    with engine.begin() as conn:
        recent_rows = conn.execute(
            select(anomaly_alerts.c.icao24).where(anomaly_alerts.c.detected_at >= cutoff)
        ).scalars().all()
        recent_icao24 = set(recent_rows)

        to_insert = []
        for item in anomalies_df.to_dict(orient="records"):
            if item["icao24"] in recent_icao24:
                continue
            recent_icao24.add(item["icao24"])
            to_insert.append(
                {
                    "detected_at": now,
                    "icao24": item["icao24"],
                    "callsign": item["callsign"],
                    "flight_phase": item["flight_phase"],
                    "anomaly_score": float(item["anomaly_score"]),
                    "baro_altitude": float(item["baro_altitude"]),
                    "velocity": float(item["velocity"]),
                    "vertical_rate": float(item["vertical_rate"]),
                }
            )

        if to_insert:
            conn.execute(anomaly_alerts.insert(), to_insert)
            logger.info("Recorded %d new anomaly alerts.", len(to_insert))


@app.get("/health")
def health() -> Dict[str, Any]:
    """Return service health, model readiness, quota status, and active model metadata."""
    return {
        "status": "ok",
        "model_loaded": bool(model_state["loaded"]),
        "opensky_quota": get_quota_status(),
        "metadata": model_state["metadata"],
    }


@app.get("/live-radar")
def live_radar(
    scope: Literal["peru", "world", "andean"] = Query(
        default="peru", description="Geographic radar scope: peru or world"
    ),
) -> Dict[str, Any]:
    """Return live or fallback airspace flights for Peru Only or Worldwide scored by active ML models."""
    _ensure_model_loaded()
    now_mono = time.monotonic()
    ttl = CACHE_TTL_BY_SCOPE.get(scope, 60)

    scope_cache = radar_cache[scope]
    if scope_cache["payload"] is not None and (now_mono - scope_cache["timestamp"]) < ttl:
        return scope_cache["payload"]

    source = "live_opensky"
    df = pd.DataFrame()
    try:
        df = fetch_opensky_flights(SCOPE_BBOXES[scope], region_scope=scope)
    except OpenSkyFetchError as exc:
        logger.warning("Live OpenSky query (%s) failed: %s. Using DB fallback.", scope, exc)

    if df.empty:
        source = "db_fallback"
        df = _load_db_fallback_flights(scope)

    scored_df = _score_flights_df(df)
    _record_new_anomalies(scored_df)

    total_evaluated = int(len(scored_df))
    total_anomalies = int(scored_df["is_anomaly"].sum()) if not scored_df.empty else 0
    flights_out = scored_df.to_dict(orient="records") if not scored_df.empty else []

    payload = {
        "scope": scope,
        "source": source,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "summary": {
            "total_flights": total_evaluated,
            "displayed_flights": len(flights_out),
            "anomaly_count": total_anomalies,
            "normal_count": total_evaluated - total_anomalies,
            "model_version": model_state["metadata"].get("model_version"),
        },
        "flights": flights_out,
    }

    scope_cache["timestamp"] = now_mono
    scope_cache["payload"] = payload
    return payload


@app.post("/predict", response_model=PredictResponse)
def predict(req: PredictRequest) -> PredictResponse:
    """Predict flight phase and anomaly verdict for custom telemetry values."""
    _ensure_model_loaded()
    features_df = engineer_single_features(
        baro_altitude=req.baro_altitude,
        velocity=req.velocity,
        vertical_rate=req.vertical_rate,
    )
    X_scaled = model_state["scaler"].transform(features_df[FEATURE_COLUMNS].to_numpy(dtype=float))

    cluster_id = str(int(model_state["kmeans"].predict(X_scaled)[0]))
    cluster_names = model_state["metadata"].get("cluster_names", {})
    flight_phase = cluster_names.get(cluster_id, f"Cluster {cluster_id}")

    iso_pred = int(model_state["isoforest"].predict(X_scaled)[0])
    anomaly_score = float(model_state["isoforest"].decision_function(X_scaled)[0])
    verdict = "ANOMALY" if iso_pred == -1 else "NORMAL"

    return PredictResponse(
        flight_phase=flight_phase,
        anomaly_score=round(anomaly_score, 6),
        verdict=verdict,
    )


@app.get("/metrics")
def metrics() -> Dict[str, Any]:
    """Return the latest 30 model runs and latest 50 anomaly alerts."""
    with engine.connect() as conn:
        runs_rows = conn.execute(
            select(model_runs).order_by(desc(model_runs.c.trained_at), desc(model_runs.c.id)).limit(30)
        ).mappings().all()

        alerts_rows = conn.execute(
            select(anomaly_alerts)
            .order_by(desc(anomaly_alerts.c.detected_at), desc(anomaly_alerts.c.id))
            .limit(50)
        ).mappings().all()

    runs_list = []
    for r in runs_rows:
        item = dict(r)
        if item.get("trained_at") is not None:
            item["trained_at"] = item["trained_at"].isoformat()
        runs_list.append(item)

    alerts_list = []
    for a in alerts_rows:
        item = dict(a)
        if item.get("detected_at") is not None:
            item["detected_at"] = item["detected_at"].isoformat()
        alerts_list.append(item)

    return {
        "model_runs": runs_list,
        "anomaly_alerts": alerts_list,
    }
