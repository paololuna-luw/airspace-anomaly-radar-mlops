import logging
import os
import sys
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

import numpy as np
import pandas as pd
import requests
from dotenv import load_dotenv
from sqlalchemy import func, select

from src.db import engine, flight_telemetry, init_db
from src.features import engineer_features

load_dotenv()

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("ingest")

OPENSKY_STATES_URL = "https://opensky-network.org/api/states/all"
OPENSKY_TOKEN_URL = (
    "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token"
)

PERU_BBOX: Dict[str, float] = {
    "lamin": -18.4,
    "lomin": -81.4,
    "lamax": -0.1,
    "lomax": -68.7,
}

ANDEAN_BBOX: Dict[str, float] = {
    "lamin": -30.0,
    "lomin": -82.0,
    "lamax": 5.0,
    "lomax": -60.0,
}

SOUTH_AMERICA_BOOTSTRAP_BBOX = ANDEAN_BBOX

SCOPE_BBOXES: Dict[str, Optional[Dict[str, float]]] = {
    "peru": PERU_BBOX,
    "world": None,  # None queries the entire planet on OpenSky (/api/states/all)
    "andean": ANDEAN_BBOX,
}

# Minimum daily credit reserve: if X-Rate-Limit-Remaining drops below this floor,
# pause live OpenSky queries until reset so the account never hits 0 credits.
CREDIT_RESERVE_FLOOR = 200

_token_cache: Dict[str, Any] = {
    "access_token": None,
    "expires_at": 0.0,
}

_quota_state: Dict[str, Any] = {
    "remaining_credits": None,
    "paused_until": 0.0,
}


class OpenSkyFetchError(Exception):
    """Raised when OpenSky API fails due to rate limit, quota guard, timeout, or network error."""


def get_quota_status() -> Dict[str, Any]:
    """Return latest observed OpenSky credit status."""
    return {
        "authenticated_configured": bool(
            os.getenv("OPENSKY_CLIENT_ID", "").strip()
            and os.getenv("OPENSKY_CLIENT_SECRET", "").strip()
        ),
        "remaining_credits": _quota_state["remaining_credits"],
    }


def apply_peru_cutout(df: pd.DataFrame) -> pd.DataFrame:
    """Filter a DataFrame to Peru bounding box and exclude flights clearly over Ecuador."""
    if df.empty:
        return df
    in_bbox = (
        (df["latitude"] >= PERU_BBOX["lamin"])
        & (df["latitude"] <= PERU_BBOX["lamax"])
        & (df["longitude"] >= PERU_BBOX["lomin"])
        & (df["longitude"] <= PERU_BBOX["lomax"])
    )
    over_ecuador = (df["latitude"] > -3.5) & (df["longitude"] < -77.5)
    return df[in_bbox & (~over_ecuador)].reset_index(drop=True)


def get_opensky_token(timeout: int = 15) -> Optional[str]:
    """Request or reuse cached OAuth2 Bearer token if client credentials are configured."""
    client_id = os.getenv("OPENSKY_CLIENT_ID", "").strip()
    client_secret = os.getenv("OPENSKY_CLIENT_SECRET", "").strip()
    if not client_id or not client_secret:
        return None

    now = time.monotonic()
    if _token_cache["access_token"] and now < _token_cache["expires_at"]:
        return str(_token_cache["access_token"])

    try:
        resp = requests.post(
            OPENSKY_TOKEN_URL,
            data={
                "grant_type": "client_credentials",
                "client_id": client_id,
                "client_secret": client_secret,
            },
            timeout=timeout,
        )
        resp.raise_for_status()
        payload = resp.json()
        token = payload.get("access_token")
        expires_in = int(payload.get("expires_in", 1800))
        if token:
            _token_cache["access_token"] = token
            _token_cache["expires_at"] = now + max(expires_in - 60, 60)
            logger.info("Authenticated with OpenSky OAuth2 (token cached for ~%ds).", expires_in - 60)
            return str(token)
    except requests.RequestException as exc:
        logger.warning("OpenSky token request failed (%s). Falling back to anonymous access.", exc)
    return None


def parse_opensky_states(
    states: Optional[List[List[Any]]],
    region_scope: str = "world",
    captured_at: Optional[datetime] = None,
) -> pd.DataFrame:
    """Parse raw OpenSky state vectors by positional index and apply feature engineering."""
    if not states:
        return pd.DataFrame()

    now = captured_at or datetime.now(timezone.utc)
    records: List[Dict[str, Any]] = []

    for row in states:
        if len(row) < 12:
            continue

        on_ground = row[8]
        if on_ground is not False:
            continue

        icao24 = row[0]
        longitude = row[5]
        latitude = row[6]
        baro_altitude = row[7]
        velocity = row[9]
        vertical_rate = row[11]

        if (
            icao24 is None
            or longitude is None
            or latitude is None
            or baro_altitude is None
            or velocity is None
            or vertical_rate is None
        ):
            continue

        alt_f = float(baro_altitude)
        if alt_f <= 0.0:
            continue

        raw_callsign = row[1]
        callsign = (
            raw_callsign.strip()
            if isinstance(raw_callsign, str) and raw_callsign.strip()
            else "UNKNOWN"
        )
        origin_country = row[2] or "UNKNOWN"
        last_contact = row[4] if len(row) > 4 else None
        true_track = row[10]
        geo_altitude = row[13] if len(row) > 13 else None
        squawk = row[14] if len(row) > 14 else None
        pos_source = row[16] if len(row) > 16 else 0

        records.append(
            {
                "captured_at": now,
                "icao24": str(icao24).strip(),
                "callsign": callsign,
                "origin_country": str(origin_country).strip(),
                "longitude": float(longitude),
                "latitude": float(latitude),
                "baro_altitude": alt_f,
                "geo_altitude": float(geo_altitude) if geo_altitude is not None else alt_f,
                "velocity": float(velocity),
                "vertical_rate": float(vertical_rate),
                "true_track": float(true_track) if true_track is not None else 0.0,
                "squawk": str(squawk).strip() if squawk else None,
                "position_source": int(pos_source) if pos_source is not None else 0,
                "last_contact": int(last_contact) if last_contact is not None else None,
                "region_scope": region_scope,
            }
        )

    if not records:
        return pd.DataFrame()

    df = pd.DataFrame(records)
    if region_scope == "peru":
        df = apply_peru_cutout(df)
        if df.empty:
            return df

    return engineer_features(df)


def fetch_opensky_flights(
    bbox: Optional[Dict[str, float]] = None,
    region_scope: str = "world",
    timeout: int = 25,
) -> pd.DataFrame:
    """Fetch live aircraft state vectors from OpenSky Network with daily credit reserve protection."""
    now = time.monotonic()
    if now < _quota_state["paused_until"]:
        raise OpenSkyFetchError(
            f"Daily credit reserve guard active (remaining={_quota_state['remaining_credits']}). Using DB fallback."
        )

    headers: Dict[str, str] = {}
    token = get_opensky_token()
    if token:
        headers["Authorization"] = f"Bearer {token}"

    try:
        resp = requests.get(
            OPENSKY_STATES_URL,
            params=bbox if bbox else None,
            headers=headers,
            timeout=timeout,
        )

        rem_header = resp.headers.get("X-Rate-Limit-Remaining")
        if rem_header is not None and rem_header.isdigit():
            rem_credits = int(rem_header)
            _quota_state["remaining_credits"] = rem_credits
            logger.info("OpenSky X-Rate-Limit-Remaining: %d credits.", rem_credits)
            if rem_credits < CREDIT_RESERVE_FLOOR:
                # Pause live queries for 30 minutes to protect remaining daily quota
                _quota_state["paused_until"] = now + 1800
                logger.warning(
                    "OpenSky credits (%d) below reserve floor (%d). Activating 30m quota guard.",
                    rem_credits,
                    CREDIT_RESERVE_FLOOR,
                )

        if resp.status_code == 429:
            retry_after = int(resp.headers.get("X-Rate-Limit-Retry-After-Seconds", "300"))
            _quota_state["paused_until"] = now + min(max(retry_after, 60), 1800)
            raise OpenSkyFetchError("OpenSky API rate limit exceeded (HTTP 429).")

        resp.raise_for_status()
        payload = resp.json()
    except requests.Timeout as exc:
        raise OpenSkyFetchError(f"OpenSky API request timed out: {exc}") from exc
    except requests.RequestException as exc:
        raise OpenSkyFetchError(f"OpenSky API request failed: {exc}") from exc

    states = payload.get("states") or []
    df = parse_opensky_states(states, region_scope=region_scope)
    logger.info("Fetched %d valid airborne flights from OpenSky (%s).", len(df), region_scope)
    return df


def count_telemetry_rows() -> int:
    """Return total row count in flight_telemetry."""
    init_db()
    with engine.connect() as conn:
        result = conn.execute(select(func.count()).select_from(flight_telemetry)).scalar()
    return int(result or 0)


def save_telemetry(df: pd.DataFrame) -> int:
    """Persist parsed telemetry DataFrame to flight_telemetry (filtering to DB columns)."""
    if df.empty:
        return 0
    init_db()
    db_cols = [c.name for c in flight_telemetry.columns if c.name != "id" and c.name in df.columns]
    records = df[db_cols].to_dict(orient="records")
    with engine.begin() as conn:
        conn.execute(flight_telemetry.insert(), records)
    logger.info("Inserted %d records into flight_telemetry.", len(records))
    return len(records)


def run_ingest(force_bootstrap: bool = False, world_sample_cap: int = 450) -> int:
    """Ingest real Peru flights plus a spatially stratified worldwide sample for training & DB fallback."""
    init_db()
    inserted = 0
    try:
        world_df = fetch_opensky_flights(bbox=None, region_scope="world")
        if world_df.empty:
            return 0

        # Extract 100% of real Peru flights from the global snapshot (0 extra API credits!)
        peru_df = apply_peru_cutout(world_df).copy()
        if not peru_df.empty:
            peru_df["region_scope"] = "peru"
            inserted += save_telemetry(peru_df)

        # Save a spatially stratified worldwide sample sorted by longitude so all continents are covered
        sorted_world = world_df.sort_values("longitude").reset_index(drop=True)
        if len(sorted_world) > world_sample_cap:
            indices = np.linspace(0, len(sorted_world) - 1, world_sample_cap, dtype=int)
            sampled_world = sorted_world.iloc[indices].copy()
        else:
            sampled_world = sorted_world.copy()

        sampled_world["region_scope"] = "world"
        inserted += save_telemetry(sampled_world)
        return inserted
    except OpenSkyFetchError as exc:
        existing_rows = count_telemetry_rows()
        logger.warning("Ingest encountered OpenSky issue: %s (existing DB rows: %d)", exc, existing_rows)
        if existing_rows > 0:
            logger.info("Existing data present in DB; exiting cleanly with status 0.")
            return 0
        raise


if __name__ == "__main__":
    try:
        count = run_ingest()
        logger.info("Ingestion finished. Inserted %d new rows.", count)
    except OpenSkyFetchError as exc:
        logger.error("Ingestion failed with no fallback data in DB: %s", exc)
        sys.exit(1)
