# Peru & Global Airspace Anomaly Radar

Real-time ADS-B airspace surveillance, unsupervised flight-phase clustering, kinematic anomaly detection, and automated cloud MLOps governance.

---

## Overview

**Peru & Global Airspace Anomaly Radar** ingests live transponder state vectors from the **OpenSky Network REST API** (supporting both **Peru Airspace** with Ecuador border cutout and **Worldwide** global traffic), engineers kinematic features, and evaluates every airborne aircraft in real time using an automated unsupervised machine learning pipeline:

- **Flight Phase Clustering (`KMeans`):** Dynamically tuned via **Optuna** and semantically mapped by ascending centroid altitude (`Low-Altitude / Approach`, `Climb / Descent`, `Cruising`, etc.).
- **Kinematic Anomaly Detection (`IsolationForest`):** Tuned via **Optuna** to maximize normalized decision-score separation between nominal flight envelopes and anomalous maneuvers (extreme dives, unusual low-altitude high-speed profiles, rapid vertical rates).
- **Population Stability Index (`PSI`) & Quality Gate:** Monitors telemetry distribution drift (`q=5` quantiles) and enforces an automated quality gate (`Silhouette Score >= 0.25`) before promoting new artifacts to `models/latest/`.

---

## Architecture

1. **Data Ingestion (`src/ingest.py`):** OAuth2 client-credentials authentication with token caching, daily credit reserve protection (`X-Rate-Limit-Remaining`), and automatic fallback.
2. **Hybrid Database Layer (`src/db.py`):** Seamless `SQLAlchemy` engine supporting **Neon / Supabase Serverless PostgreSQL** in production (`pool_pre_ping=True`, `pool_recycle=300`) and **SQLite** for zero-config local execution.
3. **Training & Governance (`src/train.py`):** Optuna hyperparameter optimization (15 trials per study), PSI drift calculation, artifact serialization (`models/latest/`), and run registry logging (`model_runs`).
4. **Inference Microservice (`api/main.py`):** **FastAPI** backend with `lifespan` artifact management, scope-isolated server-side caching (`peru` & `world`), 10-minute `icao24` alert deduplication, and REST endpoints (`/health`, `/live-radar`, `/predict`, `/metrics`).
5. **Aeronautical Command Portal (`frontend/`):** **Next.js 14 (TypeScript, Tailwind CSS, React-Leaflet, HTML5 Canvas, Recharts)** featuring:
   - Hardware-accelerated HTML5 `<canvas>` rendering capable of plotting **7,000+ live global aircraft at 60 FPS**.
   - Instant zero-API-call toggle between **Summary** (`~1,200` spatially balanced tracks + top anomalies) and **Full** (`100%` airborne traffic).
   - Multi-layer Esri cartography (`Topo`, `Light Gray`, `Satellite`) without external API keys.
   - OpenSky-style **Aircraft Inspector** with live airframe photography (Planespotters Hex API), ICAO airline decoding, dual aviation/metric units (`kt`, `ft`, `FL`, `ft/min`, `WGS84`, `Squawk`), paginated anomaly queue, and an on-demand **ML Telemetry Simulator** modal.
6. **CI/CD & Continuous Retraining (`.github/workflows/`):**
   - `ci.yml`: Automated `pytest` verification on push and pull requests.
   - `ingest.yml`: Scheduled telemetry collection every 2 hours (`0 */2 * * *`).
   - `mlops_retrain.yml`: Automated retraining every 6 hours (`0 */6 * * *`), quality-gate validation, `pytest` regression checks, and automated artifact commits.

---

## Repository Structure

```text
├── .github/workflows/
│   ├── ci.yml
│   ├── ingest.yml
│   └── mlops_retrain.yml
├── api/
│   └── main.py               # FastAPI inference & live-radar service
├── frontend/                 # Next.js + Tailwind + Leaflet/Canvas UI (Vercel-ready)
│   └── src/
│       ├── app/page.tsx
│       ├── components/
│       │   ├── AircraftInspector.tsx
│       │   ├── RadarMap.tsx
│       │   └── RadarMapClient.tsx
│       ├── lib/api.ts
│       └── types/radar.ts
├── models/latest/            # Versioned approved ML artifacts (scaler, kmeans, isoforest, metadata)
├── src/
│   ├── db.py                 # Hybrid PostgreSQL / SQLite persistence
│   ├── features.py           # Shared kinematic feature engineering
│   ├── ingest.py             # OpenSky OAuth2 & quota-guarded ingestion
│   └── train.py              # Unsupervised training, Optuna & PSI drift
├── tests/
│   └── test_pipeline.py      # End-to-end API, artifact & feature test suite
├── render.yaml               # Render cloud deployment blueprint
└── requirements.txt
```

---

## Local Quickstart

### 1. Backend & ML Pipeline (Python 3.11+)

```bash
python -m venv .venv
# Windows:
.\.venv\Scripts\pip install -r requirements.txt
# Linux / macOS:
# source .venv/bin/activate && pip install -r requirements.txt

cp .env.example .env
python -m src.ingest
python -m src.train
pytest -v

uvicorn api.main:app --host 0.0.0.0 --port 8000 --reload
```

### 2. Frontend Portal (Node.js 20+)

```bash
cd frontend
cp .env.example .env.local
npm install
npm run dev
```

Open `http://localhost:3000` in your browser (FastAPI interactive docs at `http://localhost:8000/docs`).

---

## Cloud Deployment

- **Database (Neon PostgreSQL):** Set `DATABASE_URL` (`postgresql://...?sslmode=require`).
- **GitHub Actions Secrets:** Configure `DATABASE_URL`, `OPENSKY_CLIENT_ID`, and `OPENSKY_CLIENT_SECRET`.
- **Backend (Render Web Service):** Connect repository using `render.yaml` and add `DATABASE_URL`, `OPENSKY_CLIENT_ID`, and `OPENSKY_CLIENT_SECRET`.
- **Frontend (Vercel):** Import repository with **Root Directory** set to `frontend` and environment variable `NEXT_PUBLIC_API_URL` pointing to your Render HTTPS URL.
