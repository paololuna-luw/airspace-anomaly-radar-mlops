export type RadarScope = "peru" | "world";

export interface FlightTelemetry {
  icao24: string;
  callsign: string;
  origin_country: string;
  longitude: number;
  latitude: number;
  baro_altitude: number;
  geo_altitude?: number;
  velocity: number;
  vertical_rate: number;
  true_track: number;
  squawk?: string | null;
  telemetry_source?: string;
  contact_age_s?: number | null;
  flight_phase: string;
  anomaly_score: number;
  is_anomaly: boolean;
  verdict: "NORMAL" | "ANOMALY";
}

export interface LiveRadarSummary {
  total_flights: number;
  displayed_flights?: number;
  anomaly_count: number;
  normal_count: number;
  model_version: string | null;
}

export interface LiveRadarResponse {
  scope: RadarScope;
  source: "live_opensky" | "db_fallback";
  timestamp: string;
  summary: LiveRadarSummary;
  flights: FlightTelemetry[];
}

export interface ModelMetadata {
  model_version: string;
  trained_at: string;
  n_samples: number;
  silhouette_score: number;
  davies_bouldin: number;
  anomaly_rate: number;
  psi_drift: number;
  cluster_names: Record<string, string>;
  best_params: {
    kmeans?: { k: number };
    isoforest?: {
      n_estimators: number;
      max_samples: number;
      contamination: number;
    };
  };
  feature_columns: string[];
  status: string;
}

export interface HealthResponse {
  status: string;
  model_loaded: boolean;
  metadata: ModelMetadata | null;
}

export interface ModelRunRecord {
  id: number;
  trained_at: string;
  silhouette_score: number;
  davies_bouldin: number;
  anomaly_rate: number;
  psi_drift: number;
  n_samples: number;
  best_params_json: string;
  status: string;
}

export interface AnomalyAlertRecord {
  id: number;
  detected_at: string;
  icao24: string;
  callsign: string;
  flight_phase: string;
  anomaly_score: number;
  baro_altitude: number;
  velocity: number;
  vertical_rate: number;
}

export interface MetricsResponse {
  model_runs: ModelRunRecord[];
  anomaly_alerts: AnomalyAlertRecord[];
}

export interface PredictRequest {
  baro_altitude: number;
  velocity: number;
  vertical_rate: number;
}

export interface PredictResponse {
  flight_phase: string;
  anomaly_score: number;
  verdict: "NORMAL" | "ANOMALY";
}

export function getPhaseColor(flightPhase: string, isAnomaly: boolean): string {
  if (isAnomaly) return "#DC2626"; // Institutional Crimson
  const normalized = flightPhase.toLowerCase();
  if (normalized.includes("low-altitude") || normalized.includes("approach")) {
    return "#0F766E"; // Petrol Teal
  }
  if (
    normalized.includes("climb") ||
    normalized.includes("descent") ||
    normalized.includes("transition") ||
    normalized.includes("mid-altitude")
  ) {
    return "#D97706"; // Dark Amber
  }
  return "#1D4ED8"; // Aeronautical Royal/Navy Blue
}

// Aeronautical unit conversions (ICAO standard)
export function metersToFeet(m: number): number {
  return Math.round(m * 3.28084);
}

export function metersToFlightLevel(m: number): string {
  const fl = Math.round((m * 3.28084) / 100);
  return `FL${String(Math.max(fl, 0)).padStart(3, "0")}`;
}

export function mpsToKnots(mps: number): number {
  return Math.round(mps * 1.94384);
}

export function mpsToKmh(mps: number): number {
  return Math.round(mps * 3.6);
}

export function mpsToFpm(mps: number): number {
  return Math.round(mps * 196.85);
}

export function headingToCardinal(deg: number): string {
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const normalized = ((deg % 360) + 360) % 360;
  return dirs[Math.round(normalized / 45) % 8];
}

const ICAO_AIRLINES: Record<string, string> = {
  LPE: "LATAM Airlines Peru",
  LAN: "LATAM Airlines",
  TAM: "LATAM Airlines Brasil",
  LNE: "LATAM Airlines Ecuador",
  LXP: "LATAM Express",
  SKU: "SKY Airline",
  SKX: "SKY Airline Peru",
  JAT: "JetSMART",
  JAP: "JetSMART Peru",
  SRU: "Star Peru",
  atg: "ATSA Airlines",
  AVA: "Avianca",
  GLG: "Avianca Ecuador",
  ARE: "LATAM Colombia",
  CMP: "Copa Airlines",
  ARG: "Aerolineas Argentinas",
  AZU: "Azul Brazilian Airlines",
  GLO: "GOL Linhas Aereas",
  AMX: "Aeromexico",
  VOI: "Volaris",
  VIV: "Viva Aerobus",
  AAL: "American Airlines",
  UAL: "United Airlines",
  DAL: "Delta Air Lines",
  SWA: "Southwest Airlines",
  JBU: "JetBlue Airways",
  ASA: "Alaska Airlines",
  NKS: "Spirit Airlines",
  FFT: "Frontier Airlines",
  ACA: "Air Canada",
  WJA: "WestJet",
  FDX: "FedEx Express",
  UPS: "UPS Airlines",
  GTI: "Atlas Air",
  BAW: "British Airways",
  AFR: "Air France",
  DLH: "Lufthansa",
  KLM: "KLM Royal Dutch Airlines",
  IBE: "Iberia",
  AEA: "Air Europa",
  RYR: "Ryanair",
  EZY: "easyJet",
  WZZ: "Wizz Air",
  THY: "Turkish Airlines",
  SWR: "SWISS",
  SAS: "Scandinavian Airlines",
  FIN: "Finnair",
  TAP: "TAP Air Portugal",
  UAE: "Emirates",
  QTR: "Qatar Airways",
  ETD: "Etihad Airways",
  SIA: "Singapore Airlines",
  CPA: "Cathay Pacific",
  ANA: "All Nippon Airways",
  JAL: "Japan Airlines",
  KAL: "Korean Air",
  QFA: "Qantas",
  CCA: "Air China",
  CSN: "China Southern",
  CES: "China Eastern",
};

export function decodeOperatorFromCallsign(callsign: string): string {
  const clean = (callsign || "").trim().toUpperCase();
  if (!clean || clean === "UNKNOWN") return "Unlisted / General Aviation";
  const prefix = clean.slice(0, 3);
  if (/^[A-Z]{3}$/.test(prefix) && ICAO_AIRLINES[prefix]) {
    return ICAO_AIRLINES[prefix];
  }
  if (/^(N[0-9]|OB-|CC-|LV-|PR-|PT-|PP-|HK-|HC-|CP-|TG-|XA-|XB-)/.test(clean)) {
    return "Private / Civil Registration";
  }
  return "Commercial / Charter Operator";
}
