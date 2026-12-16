import {
  HealthResponse,
  LiveRadarResponse,
  MetricsResponse,
  PredictRequest,
  PredictResponse,
  RadarScope,
} from "@/types/radar";

export const API_BASE_URL = (
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000"
).replace(/\/$/, "");

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch(`${API_BASE_URL}/health`, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Health check failed (${res.status})`);
  }
  return res.json();
}

export async function fetchLiveRadar(scope: RadarScope): Promise<LiveRadarResponse> {
  const res = await fetch(`${API_BASE_URL}/live-radar?scope=${scope}`, {
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Live radar request failed (${res.status})`);
  }
  return res.json();
}

export async function fetchMetrics(): Promise<MetricsResponse> {
  const res = await fetch(`${API_BASE_URL}/metrics`, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Metrics request failed (${res.status})`);
  }
  return res.json();
}

export async function predictTelemetry(
  payload: PredictRequest
): Promise<PredictResponse> {
  const res = await fetch(`${API_BASE_URL}/predict`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Prediction request failed (${res.status})`);
  }
  return res.json();
}
