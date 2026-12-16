import numpy as np
import pandas as pd

FEATURE_COLUMNS = [
    "baro_altitude",
    "velocity",
    "vertical_rate",
    "speed_altitude_ratio",
    "abs_vertical_rate",
]


def engineer_features(df: pd.DataFrame) -> pd.DataFrame:
    """Compute derived kinematic features for flight telemetry DataFrames."""
    out = df.copy()
    altitude = pd.to_numeric(out["baro_altitude"], errors="coerce").to_numpy(dtype=float)
    velocity = pd.to_numeric(out["velocity"], errors="coerce").to_numpy(dtype=float)
    vertical_rate = pd.to_numeric(out["vertical_rate"], errors="coerce").to_numpy(dtype=float)

    clipped_alt = np.clip(altitude, 100.0, None)
    speed_altitude_ratio = velocity / clipped_alt
    abs_vertical_rate = np.abs(vertical_rate)

    out["baro_altitude"] = altitude
    out["velocity"] = velocity
    out["vertical_rate"] = vertical_rate
    out["speed_altitude_ratio"] = np.nan_to_num(speed_altitude_ratio, nan=0.0, posinf=0.0, neginf=0.0)
    out["abs_vertical_rate"] = np.nan_to_num(abs_vertical_rate, nan=0.0, posinf=0.0, neginf=0.0)
    return out


def engineer_single_features(baro_altitude: float, velocity: float, vertical_rate: float) -> pd.DataFrame:
    """Build a single-row feature DataFrame from raw telemetry inputs."""
    df = pd.DataFrame(
        [
            {
                "baro_altitude": float(baro_altitude),
                "velocity": float(velocity),
                "vertical_rate": float(vertical_rate),
            }
        ]
    )
    return engineer_features(df)[FEATURE_COLUMNS]
