import os
from datetime import datetime, timezone
from dotenv import load_dotenv
from sqlalchemy import (
    Column,
    DateTime,
    Float,
    Integer,
    MetaData,
    String,
    Table,
    Text,
    create_engine,
)

load_dotenv()


def get_database_url() -> str:
    """Resolve DATABASE_URL from environment with SQLite fallback and psycopg2 driver normalization."""
    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return "sqlite:///local_airspace.db"
    if url.startswith("postgres://"):
        url = "postgresql+psycopg2://" + url[len("postgres://") :]
    elif url.startswith("postgresql://"):
        url = "postgresql+psycopg2://" + url[len("postgresql://") :]
    return url


DATABASE_URL = get_database_url()

if DATABASE_URL.startswith("sqlite"):
    engine = create_engine(
        DATABASE_URL,
        connect_args={"check_same_thread": False},
    )
else:
    engine = create_engine(
        DATABASE_URL,
        pool_pre_ping=True,
        pool_recycle=300,
    )

metadata = MetaData()

flight_telemetry = Table(
    "flight_telemetry",
    metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("captured_at", DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc)),
    Column("icao24", String(32), nullable=False, index=True),
    Column("callsign", String(32), nullable=False),
    Column("origin_country", String(128), nullable=True),
    Column("longitude", Float, nullable=False),
    Column("latitude", Float, nullable=False),
    Column("baro_altitude", Float, nullable=False),
    Column("velocity", Float, nullable=False),
    Column("vertical_rate", Float, nullable=False),
    Column("true_track", Float, nullable=True),
    Column("speed_altitude_ratio", Float, nullable=False),
    Column("abs_vertical_rate", Float, nullable=False),
    Column("region_scope", String(64), nullable=False, default="peru"),
)

anomaly_alerts = Table(
    "anomaly_alerts",
    metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("detected_at", DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc)),
    Column("icao24", String(32), nullable=False, index=True),
    Column("callsign", String(32), nullable=False),
    Column("flight_phase", String(64), nullable=False),
    Column("anomaly_score", Float, nullable=False),
    Column("baro_altitude", Float, nullable=False),
    Column("velocity", Float, nullable=False),
    Column("vertical_rate", Float, nullable=False),
)

model_runs = Table(
    "model_runs",
    metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("trained_at", DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc)),
    Column("silhouette_score", Float, nullable=False),
    Column("davies_bouldin", Float, nullable=False),
    Column("anomaly_rate", Float, nullable=False),
    Column("psi_drift", Float, nullable=False),
    Column("n_samples", Integer, nullable=False),
    Column("best_params_json", Text, nullable=False),
    Column("status", String(32), nullable=False),
)


def init_db() -> None:
    """Create all database tables if they do not exist."""
    metadata.create_all(engine, checkfirst=True)


init_db()
