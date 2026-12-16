import json
import os
from typing import Any, Dict

import pandas as pd
import plotly.express as px
import plotly.graph_objects as go
import requests
import streamlit as st

st.set_page_config(
    page_title="Peru Airspace Anomaly Radar",
    page_icon="📡",
    layout="wide",
)


def get_api_url() -> str:
    """Resolve backend API URL from Streamlit secrets or environment."""
    try:
        secret_url = st.secrets["API_URL"]
        if secret_url:
            return str(secret_url).rstrip("/")
    except Exception:
        pass
    return os.getenv("API_URL", "http://localhost:8000").rstrip("/")


API_URL = get_api_url()
REQUEST_TIMEOUT = 45


@st.cache_data(ttl=30)
def fetch_health(api_url: str) -> Dict[str, Any]:
    resp = requests.get(f"{api_url}/health", timeout=REQUEST_TIMEOUT)
    resp.raise_for_status()
    return resp.json()


@st.cache_data(ttl=30)
def fetch_live_radar(api_url: str) -> Dict[str, Any]:
    resp = requests.get(f"{api_url}/live-radar", timeout=REQUEST_TIMEOUT)
    resp.raise_for_status()
    return resp.json()


@st.cache_data(ttl=30)
def fetch_metrics(api_url: str) -> Dict[str, Any]:
    resp = requests.get(f"{api_url}/metrics", timeout=REQUEST_TIMEOUT)
    resp.raise_for_status()
    return resp.json()


def post_prediction(api_url: str, baro_altitude: float, velocity: float, vertical_rate: float) -> Dict[str, Any]:
    resp = requests.post(
        f"{api_url}/predict",
        json={
            "baro_altitude": baro_altitude,
            "velocity": velocity,
            "vertical_rate": vertical_rate,
        },
        timeout=REQUEST_TIMEOUT,
    )
    resp.raise_for_status()
    return resp.json()


st.title("Peru Airspace Anomaly Radar")
st.caption("Unsupervised Flight Phase Clustering & Real-Time Kinematic Anomaly Detection")

try:
    health_data = fetch_health(API_URL)
    radar_data = fetch_live_radar(API_URL)
    metrics_data = fetch_metrics(API_URL)
except requests.Timeout:
    st.warning("The backend API is waking up or taking longer than expected. Please wait a few seconds and refresh.")
    st.stop()
except requests.RequestException as exc:
    st.error(f"Unable to reach backend API at `{API_URL}`: {exc}")
    st.info("If deployed on a free cloud tier, the service may be cold-starting. Try refreshing in 15-30 seconds.")
    st.stop()

metadata = health_data.get("metadata") or {}
summary = radar_data.get("summary") or {}
flights = radar_data.get("flights") or []
flights_df = pd.DataFrame(flights)

tab1, tab2, tab3 = st.tabs(
    [
        "Live Airspace Radar",
        "Model & Telemetry Analytics",
        "MLOps & CI/CD Governance",
    ]
)

with tab1:
    source_label = "Live OpenSky" if radar_data.get("source") == "live_opensky" else "DB Fallback"
    col1, col2, col3, col4 = st.columns(4)
    col1.metric("Active Flights", summary.get("total_flights", 0))
    col2.metric("Detected Anomalies", summary.get("anomaly_count", 0))
    col3.metric("Data Source", source_label)
    col4.metric("Active Model Version", metadata.get("model_version", "N/A"))

    if not flights_df.empty:
        flights_df["marker_size"] = flights_df["is_anomaly"].apply(lambda x: 16 if x else 8)
        flights_df["display_group"] = flights_df.apply(
            lambda r: "ANOMALY" if r["is_anomaly"] else r["flight_phase"], axis=1
        )

        color_map = {
            "ANOMALY": "#FF2B2B",
            "Low-Altitude / Approach": "#00D4FF",
            "Climb / Descent": "#FFB020",
            "Mid-Altitude / Transition": "#FFB020",
            "Cruising": "#2ECC71",
            "Standard Cruise": "#2ECC71",
            "High-Altitude Cruise": "#9B59B6",
        }

        fig_map = px.scatter_map(
            flights_df,
            lat="latitude",
            lon="longitude",
            color="display_group",
            size="marker_size",
            size_max=18,
            color_discrete_map=color_map,
            hover_name="callsign",
            hover_data={
                "origin_country": True,
                "baro_altitude": ":.1f",
                "velocity": ":.1f",
                "vertical_rate": ":.2f",
                "anomaly_score": ":.4f",
                "marker_size": False,
                "latitude": False,
                "longitude": False,
            },
            zoom=4.3,
            center={"lat": -9.5, "lon": -75.0},
            map_style="carto-darkmatter",
            height=540,
        )
        fig_map.update_layout(margin={"r": 0, "t": 10, "l": 0, "b": 0}, legend_title_text="Flight Phase / Status")
        st.plotly_chart(fig_map, use_container_width=True)
    else:
        st.info("No flight telemetry available right now.")

    st.subheader("Active Anomaly Alerts")
    if not flights_df.empty and flights_df["is_anomaly"].any():
        anomalies_df = (
            flights_df[flights_df["is_anomaly"]]
            .sort_values("anomaly_score", ascending=True)
            [
                [
                    "icao24",
                    "callsign",
                    "origin_country",
                    "flight_phase",
                    "anomaly_score",
                    "baro_altitude",
                    "velocity",
                    "vertical_rate",
                ]
            ]
        )
        st.dataframe(anomalies_df, use_container_width=True, hide_index=True)
    else:
        st.success("No active flight anomalies detected in the current radar snapshot.")

    st.divider()
    st.subheader("Test Custom Flight Telemetry")
    c_alt, c_vel, c_vr = st.columns(3)
    with c_alt:
        alt_input = st.slider("Altitude (m)", min_value=50.0, max_value=15000.0, value=10500.0, step=50.0)
    with c_vel:
        vel_input = st.slider("Velocity (m/s)", min_value=0.0, max_value=450.0, value=230.0, step=5.0)
    with c_vr:
        vr_input = st.slider("Vertical Rate (m/s)", min_value=-60.0, max_value=60.0, value=0.0, step=1.0)

    if st.button("Evaluate Telemetry", type="primary"):
        try:
            pred = post_prediction(API_URL, alt_input, vel_input, vr_input)
            r1, r2, r3 = st.columns(3)
            r1.metric("Flight Phase", pred["flight_phase"])
            r2.metric("Anomaly Score", f"{pred['anomaly_score']:.4f}")
            r3.metric("Verdict", pred["verdict"])
        except requests.Timeout:
            st.warning("Prediction request timed out while the backend is waking up. Please retry.")
        except requests.RequestException as exc:
            st.error(f"Prediction failed: {exc}")

with tab2:
    st.subheader("Active Model Performance & Drift")
    m1, m2, m3 = st.columns(3)
    m1.metric("Silhouette Score", f"{metadata.get('silhouette_score', 0.0):.4f}")
    m2.metric("Davies-Bouldin Index", f"{metadata.get('davies_bouldin', 0.0):.4f}")
    m3.metric("PSI Drift", f"{metadata.get('psi_drift', 0.0):.6f}")

    with st.expander("Optuna Best Parameters"):
        st.json(metadata.get("best_params", {}))

    if not flights_df.empty:
        col_left, col_right = st.columns(2)
        with col_left:
            st.subheader("Altitude vs. Velocity by Flight Phase")
            normal_df = flights_df[~flights_df["is_anomaly"]]
            anom_df = flights_df[flights_df["is_anomaly"]]

            fig_scatter = px.scatter(
                normal_df,
                x="velocity",
                y="baro_altitude",
                color="flight_phase",
                hover_data=["callsign", "vertical_rate", "anomaly_score"],
                labels={"velocity": "Velocity (m/s)", "baro_altitude": "Barometric Altitude (m)"},
            )
            if not anom_df.empty:
                fig_scatter.add_trace(
                    go.Scatter(
                        x=anom_df["velocity"],
                        y=anom_df["baro_altitude"],
                        mode="markers",
                        name="Anomaly",
                        marker=dict(symbol="x", size=12, color="red"),
                        text=anom_df["callsign"],
                    )
                )
            st.plotly_chart(fig_scatter, use_container_width=True)

        with col_right:
            st.subheader("Anomaly Score Distribution")
            fig_hist = px.histogram(
                flights_df,
                x="anomaly_score",
                nbins=25,
                color="verdict",
                color_discrete_map={"NORMAL": "#2ECC71", "ANOMALY": "#FF2B2B"},
                labels={"anomaly_score": "IsolationForest Decision Score"},
            )
            fig_hist.add_vline(x=0, line_dash="dash", line_color="red", annotation_text="Cutoff (0.0)")
            st.plotly_chart(fig_hist, use_container_width=True)
    else:
        st.info("Telemetry analytics will appear once flight data is loaded.")

with tab3:
    top_left, top_right = st.columns([3, 1])
    with top_left:
        st.subheader("Automated MLOps Training History")
    with top_right:
        if st.button("Refresh Live Data"):
            st.cache_data.clear()
            st.rerun()

    runs = metrics_data.get("model_runs") or []
    if runs:
        runs_df = pd.DataFrame(runs)
        st.dataframe(runs_df, use_container_width=True, hide_index=True)

        runs_sorted = runs_df.sort_values("trained_at", ascending=True)
        c_sil, c_psi = st.columns(2)
        with c_sil:
            fig_sil = px.line(
                runs_sorted,
                x="trained_at",
                y="silhouette_score",
                markers=True,
                title="Silhouette Score Evolution",
                labels={"trained_at": "Trained At", "silhouette_score": "Silhouette Score"},
            )
            fig_sil.add_hline(y=0.25, line_dash="dash", line_color="orange", annotation_text="Gate (0.25)")
            st.plotly_chart(fig_sil, use_container_width=True)

        with c_psi:
            fig_psi = px.line(
                runs_sorted,
                x="trained_at",
                y="psi_drift",
                markers=True,
                title="PSI Drift Evolution",
                labels={"trained_at": "Trained At", "psi_drift": "PSI Drift"},
            )
            st.plotly_chart(fig_psi, use_container_width=True)
    else:
        st.info("No model runs recorded yet.")
