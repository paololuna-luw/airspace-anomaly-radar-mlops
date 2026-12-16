"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  GitBranch,
  Globe2,
  Plane,
  Radar,
  RefreshCw,
  Search,
  Sliders,
  X,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import AircraftInspector from "@/components/AircraftInspector";
import RadarMapClient from "@/components/RadarMapClient";
import type { MapDisplayMode, MapJumpCommand } from "@/components/RadarMap";
import {
  fetchHealth,
  fetchLiveRadar,
  fetchMetrics,
  predictTelemetry,
} from "@/lib/api";
import {
  FlightTelemetry,
  HealthResponse,
  LiveRadarResponse,
  MetricsResponse,
  PredictResponse,
  RadarScope,
  decodeOperatorFromCallsign,
  getPhaseColor,
  metersToFeet,
  mpsToFpm,
  mpsToKnots,
} from "@/types/radar";

type ActiveTab = "radar" | "analytics" | "mlops";
type DockPhaseFilter = "all" | "anomaly" | "cruise" | "climb" | "approach";
type AlertSeverityFilter = "all" | "high" | "moderate";

const SUMMARY_MODE_CAP = 1200;
const SCATTER_SVG_CAP = 1500;
const ALERTS_PAGE_SIZE = 8;

const QUICK_SECTORS: {
  label: string;
  lat: number;
  lon: number;
  zoom: number;
  requireWorld?: boolean;
}[] = [
  { label: "Peru", lat: -9.5, lon: -75.0, zoom: 5 },
  { label: "S. America", lat: -16.0, lon: -64.0, zoom: 4, requireWorld: true },
  { label: "N. America", lat: 38.5, lon: -96.0, zoom: 4, requireWorld: true },
  { label: "Europe", lat: 49.5, lon: 11.0, zoom: 4, requireWorld: true },
  { label: "E. Asia", lat: 33.0, lon: 126.0, zoom: 4, requireWorld: true },
  { label: "World", lat: 22.0, lon: -10.0, zoom: 2, requireWorld: true },
];

function sampleUniform<T>(items: T[], maxCount: number): T[] {
  if (items.length <= maxCount || maxCount <= 0) return items;
  const result: T[] = [];
  const step = (items.length - 1) / (maxCount - 1);
  for (let i = 0; i < maxCount; i++) {
    result.push(items[Math.round(i * step)]);
  }
  return result;
}

export default function AirspaceRadarDashboard() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("radar");
  const [scope, setScope] = useState<RadarScope>("world");
  const [displayMode, setDisplayMode] = useState<MapDisplayMode>("full");

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [radarData, setRadarData] = useState<LiveRadarResponse | null>(null);
  const [metrics, setMetrics] = useState<MetricsResponse | null>(null);

  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Map Selection, Viewport Counter & FlyTo Command
  const [selectedFlight, setSelectedFlight] = useState<FlightTelemetry | null>(
    null
  );
  const [visibleOnScreen, setVisibleOnScreen] = useState<number>(0);
  const [jumpCommand, setJumpCommand] = useState<MapJumpCommand | null>(null);
  const mapSectionRef = useRef<HTMLDivElement | null>(null);

  // Right Flight Explorer Dock Filters
  const [dockSearch, setDockSearch] = useState<string>("");
  const [dockFilter, setDockFilter] = useState<DockPhaseFilter>("all");

  // Organized Paginated Anomaly Alerts State
  const [alertSearch, setAlertSearch] = useState<string>("");
  const [alertSeverity, setAlertSeverity] =
    useState<AlertSeverityFilter>("all");
  const [alertsPage, setAlertsPage] = useState<number>(1);

  // Optional Collapsible ML Telemetry Simulator Modal
  const [showSimulatorModal, setShowSimulatorModal] = useState<boolean>(false);
  const [simAltitude, setSimAltitude] = useState<number>(10500);
  const [simVelocity, setSimVelocity] = useState<number>(230);
  const [simVerticalRate, setSimVerticalRate] = useState<number>(0);
  const [simLoading, setSimLoading] = useState<boolean>(false);
  const [simResult, setSimResult] = useState<PredictResponse | null>(null);
  const [simError, setSimError] = useState<string | null>(null);

  const loadAllData = useCallback(
    async (selectedScope: RadarScope, isManualRefresh = false) => {
      if (isManualRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setErrorMsg(null);

      try {
        const [healthRes, radarRes, metricsRes] = await Promise.all([
          fetchHealth(),
          fetchLiveRadar(selectedScope),
          fetchMetrics(),
        ]);
        setHealth(healthRes);
        setRadarData(radarRes);
        setMetrics(metricsRes);
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : "Unable to connect to the FastAPI radar backend.";
        setErrorMsg(message);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    []
  );

  useEffect(() => {
    loadAllData(scope);
  }, [scope, loadAllData]);

  // Reset alerts pagination when filters or scope change
  useEffect(() => {
    setAlertsPage(1);
  }, [alertSearch, alertSeverity, scope]);

  const triggerMapJump = useCallback((lat: number, lon: number, zoom: number) => {
    setJumpCommand({ lat, lon, zoom, nonce: Date.now() + Math.random() });
  }, []);

  const handleLocateFlight = useCallback(
    (flight: FlightTelemetry) => {
      setSelectedFlight(flight);
      triggerMapJump(flight.latitude, flight.longitude, 7);
      mapSectionRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    },
    [triggerMapJump]
  );

  const handleQuickSector = (sector: (typeof QUICK_SECTORS)[number]) => {
    if (sector.requireWorld && scope !== "world") {
      setScope("world");
    }
    setTimeout(() => {
      triggerMapJump(sector.lat, sector.lon, sector.zoom);
    }, 60);
  };

  const runSimulation = async (
    altitude = simAltitude,
    velocity = simVelocity,
    verticalRate = simVerticalRate
  ) => {
    setSimLoading(true);
    setSimError(null);
    try {
      const res = await predictTelemetry({
        baro_altitude: altitude,
        velocity: velocity,
        vertical_rate: verticalRate,
      });
      setSimResult(res);
    } catch (err) {
      setSimError(
        err instanceof Error ? err.message : "Telemetry evaluation failed."
      );
    } finally {
      setSimLoading(false);
    }
  };

  const applyPreset = (preset: "normal" | "extreme") => {
    if (preset === "normal") {
      setSimAltitude(10500);
      setSimVelocity(230);
      setSimVerticalRate(0);
      runSimulation(10500, 230, 0);
    } else {
      setSimAltitude(400);
      setSimVelocity(340);
      setSimVerticalRate(-35);
      runSimulation(400, 340, -35);
    }
  };

  const flights: FlightTelemetry[] = useMemo(
    () => radarData?.flights ?? [],
    [radarData]
  );

  // Keep selectedFlight synced if live data refreshes
  useEffect(() => {
    if (!selectedFlight) return;
    const updated = flights.find((f) => f.icao24 === selectedFlight.icao24);
    if (updated) setSelectedFlight(updated);
  }, [flights, selectedFlight]);

  // Client-side zero-API-call filtering between Summary (~1,200) and Full (100% airborne)
  const mapFlights: FlightTelemetry[] = useMemo(() => {
    if (displayMode === "full" || flights.length <= SUMMARY_MODE_CAP) {
      return flights;
    }
    const anomalies = flights
      .filter((f) => f.is_anomaly)
      .sort((a, b) => a.anomaly_score - b.anomaly_score)
      .slice(0, 120);
    const normalsSorted = flights
      .filter((f) => !f.is_anomaly)
      .sort((a, b) => a.longitude - b.longitude);
    const remainingSlots = Math.max(SUMMARY_MODE_CAP - anomalies.length, 0);
    const sampledNormals = sampleUniform(normalsSorted, remainingSlots);
    return [...sampledNormals, ...anomalies];
  }, [flights, displayMode]);

  // Right Explorer Dock Filtered List
  const dockFilteredFlights = useMemo(() => {
    const q = dockSearch.trim().toLowerCase();
    return flights.filter((f) => {
      if (dockFilter === "anomaly" && !f.is_anomaly) return false;
      if (dockFilter === "cruise") {
        if (f.is_anomaly || getPhaseColor(f.flight_phase, false) !== "#1D4ED8")
          return false;
      }
      if (dockFilter === "climb") {
        if (f.is_anomaly || getPhaseColor(f.flight_phase, false) !== "#D97706")
          return false;
      }
      if (dockFilter === "approach") {
        if (f.is_anomaly || getPhaseColor(f.flight_phase, false) !== "#0F766E")
          return false;
      }

      if (!q) return true;
      return (
        f.callsign.toLowerCase().includes(q) ||
        f.origin_country.toLowerCase().includes(q) ||
        f.icao24.toLowerCase().includes(q)
      );
    });
  }, [flights, dockSearch, dockFilter]);

  // All anomalies sorted by severity
  const allAnomalies = useMemo(
    () =>
      flights
        .filter((f) => f.is_anomaly)
        .sort((a, b) => a.anomaly_score - b.anomaly_score),
    [flights]
  );

  // Filtered + Paginated Anomalies
  const filteredAnomalies = useMemo(() => {
    const q = alertSearch.trim().toLowerCase();
    return allAnomalies.filter((item) => {
      if (alertSeverity === "high" && item.anomaly_score >= -0.05) return false;
      if (alertSeverity === "moderate" && item.anomaly_score < -0.05)
        return false;
      if (!q) return true;
      return (
        item.callsign.toLowerCase().includes(q) ||
        item.origin_country.toLowerCase().includes(q) ||
        item.icao24.toLowerCase().includes(q) ||
        item.flight_phase.toLowerCase().includes(q)
      );
    });
  }, [allAnomalies, alertSearch, alertSeverity]);

  const totalAlertPages = Math.max(
    1,
    Math.ceil(filteredAnomalies.length / ALERTS_PAGE_SIZE)
  );
  const safeAlertPage = Math.min(alertsPage, totalAlertPages);
  const paginatedAnomalies = useMemo(() => {
    const start = (safeAlertPage - 1) * ALERTS_PAGE_SIZE;
    return filteredAnomalies.slice(start, start + ALERTS_PAGE_SIZE);
  }, [filteredAnomalies, safeAlertPage]);

  const metadata = health?.metadata ?? null;

  // Scatter Plot Data grouped by Phase + Anomaly (Tab 2)
  const scatterGroups = useMemo(() => {
    const source =
      flights.length > SCATTER_SVG_CAP
        ? sampleUniform(flights, SCATTER_SVG_CAP)
        : flights;

    const anomalies: FlightTelemetry[] = [];
    const cruising: FlightTelemetry[] = [];
    const transition: FlightTelemetry[] = [];
    const approach: FlightTelemetry[] = [];

    source.forEach((f) => {
      if (f.is_anomaly) {
        anomalies.push(f);
        return;
      }
      const color = getPhaseColor(f.flight_phase, false);
      if (color === "#0F766E") approach.push(f);
      else if (color === "#D97706") transition.push(f);
      else cruising.push(f);
    });

    return { anomalies, cruising, transition, approach };
  }, [flights]);

  // Histogram bins for Anomaly Score (Tab 2)
  const scoreHistogram = useMemo(() => {
    if (flights.length === 0) return [];
    let minScore = -0.15;
    let maxScore = 0.25;
    for (let i = 0; i < flights.length; i++) {
      const s = flights[i].anomaly_score;
      if (s < minScore) minScore = s;
      if (s > maxScore) maxScore = s;
    }

    const binCount = 12;
    const step = (maxScore - minScore) / binCount || 0.05;

    const bins = Array.from({ length: binCount }, (_, i) => {
      const start = minScore + i * step;
      const end = start + step;
      const midpoint = (start + end) / 2;
      return {
        range: `${start.toFixed(2)}`,
        midpoint,
        count: 0,
        isAnomalyZone: midpoint < 0,
      };
    });

    for (let i = 0; i < flights.length; i++) {
      const s = flights[i].anomaly_score;
      const idx = Math.min(
        Math.max(Math.floor((s - minScore) / step), 0),
        binCount - 1
      );
      bins[idx].count += 1;
    }

    return bins;
  }, [flights]);

  // Chronological Model Runs for MLOps Line Charts (Tab 3)
  const chronologicalRuns = useMemo(() => {
    const runs = metrics?.model_runs ?? [];
    return [...runs].reverse().map((r, idx) => ({
      ...r,
      runLabel: `#${r.id ?? idx + 1}`,
    }));
  }, [metrics]);

  const totalFlightsCount = radarData?.summary.total_flights ?? flights.length;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Compact Institutional Command Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-5">
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-md bg-blue-900 text-white">
                <Radar className="h-4 w-4" />
              </div>
              <div>
                <h1 className="text-sm font-semibold tracking-tight text-slate-900 sm:text-base">
                  Peru &amp; Global Airspace Anomaly Radar
                </h1>
                <p className="hidden text-[11px] text-slate-500 md:block">
                  ADS-B Aeronautical Surveillance &middot; Unsupervised KMeans &amp; IsolationForest MLOps
                </p>
              </div>
            </div>

            {/* Integrated Formal Navigation Tabs */}
            <nav className="hidden items-center gap-1 lg:flex" aria-label="Tabs">
              <button
                type="button"
                onClick={() => setActiveTab("radar")}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                  activeTab === "radar"
                    ? "bg-blue-50 font-semibold text-blue-900"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <Radar className="h-3.5 w-3.5" />
                Live Airspace Radar
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("analytics")}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                  activeTab === "analytics"
                    ? "bg-blue-50 font-semibold text-blue-900"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <BarChart3 className="h-3.5 w-3.5" />
                Telemetry Analytics
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("mlops")}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                  activeTab === "mlops"
                    ? "bg-blue-50 font-semibold text-blue-900"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <GitBranch className="h-3.5 w-3.5" />
                MLOps Governance
              </button>
            </nav>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Region Selector: Peru Only vs Worldwide */}
            <div className="inline-flex rounded-md border border-slate-200 bg-slate-100 p-0.5">
              <button
                type="button"
                onClick={() => setScope("peru")}
                className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition ${
                  scope === "peru"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <Plane className="h-3.5 w-3.5 text-blue-900" />
                Peru Only
              </button>
              <button
                type="button"
                onClick={() => setScope("world")}
                className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition ${
                  scope === "world"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <Globe2 className="h-3.5 w-3.5 text-blue-900" />
                Worldwide
              </button>
            </div>

            {/* Optional ML Simulator Button (opens modal on demand) */}
            <button
              type="button"
              onClick={() => setShowSimulatorModal(true)}
              className="inline-flex items-center gap-1.5 rounded-md border border-blue-900/25 bg-blue-50/70 px-3 py-1.5 text-xs font-medium text-blue-900 transition hover:bg-blue-100/70"
            >
              <Sliders className="h-3.5 w-3.5" />
              ML Simulator
            </button>

            {/* Discreet API Source Status Badge */}
            <div
              className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium ${
                radarData?.source === "live_opensky"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : radarData?.source === "db_fallback"
                  ? "border-amber-200 bg-amber-50 text-amber-800"
                  : "border-slate-200 bg-slate-100 text-slate-600"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  radarData?.source === "live_opensky"
                    ? "bg-emerald-600"
                    : radarData?.source === "db_fallback"
                    ? "bg-amber-600"
                    : "bg-slate-400"
                }`}
              />
              {radarData?.source === "live_opensky"
                ? "Live OpenSky"
                : radarData?.source === "db_fallback"
                ? "DB Fallback"
                : "Connecting..."}
            </div>

            {/* Refresh Live Data Button */}
            <button
              type="button"
              onClick={() => loadAllData(scope, true)}
              disabled={refreshing || loading}
              title="Refresh cached/live telemetry"
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-slate-600 ${
                  refreshing || loading ? "animate-spin text-blue-900" : ""
                }`}
              />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>
        </div>

        {/* Mobile/Tablet Tab Strip */}
        <div className="flex gap-4 border-t border-slate-100 px-4 py-1.5 lg:hidden">
          {(
            [
              { id: "radar", label: "Live Radar" },
              { id: "analytics", label: "Analytics" },
              { id: "mlops", label: "MLOps Governance" },
            ] as { id: ActiveTab; label: string }[]
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`text-xs font-medium ${
                activeTab === t.id
                  ? "font-semibold text-blue-900 underline underline-offset-4"
                  : "text-slate-600"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </header>

      <main className="mx-auto max-w-[1680px] space-y-4 px-4 py-4 sm:px-5">
        {errorMsg && (
          <div className="flex items-center justify-between rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-900">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-red-700" />
              <span>
                Backend API unreachable or waking up: <strong>{errorMsg}</strong>
              </span>
            </div>
            <button
              type="button"
              onClick={() => loadAllData(scope, true)}
              className="rounded border border-red-300 bg-white px-2.5 py-1 text-xs font-medium text-red-800 hover:bg-red-50"
            >
              Retry
            </button>
          </div>
        )}

        {/* Compact Single-Row Operational Telemetry Ribbon (maximizes vertical space for Map) */}
        <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5 tabular-nums">
          <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3.5 py-2.5">
            <div>
              <div className="text-[11px] font-medium text-slate-500">
                Total Tracked
              </div>
              <div className="font-mono text-lg font-semibold text-slate-900">
                {totalFlightsCount.toLocaleString()}
              </div>
            </div>
            <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[10px] text-slate-600">
              {displayMode === "full" ? "Full" : "Summary"}
            </span>
          </div>

          <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3.5 py-2.5">
            <div>
              <div className="text-[11px] font-medium text-slate-500">
                On Screen (Viewport)
              </div>
              <div className="font-mono text-lg font-semibold text-blue-900">
                {visibleOnScreen.toLocaleString()}
              </div>
            </div>
            <span className="text-[11px] text-slate-400">Visible</span>
          </div>

          <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3.5 py-2.5">
            <div>
              <div className="text-[11px] font-medium text-slate-500">
                Kinematic Anomalies
              </div>
              <div
                className={`font-mono text-lg font-semibold ${
                  allAnomalies.length > 0 ? "text-red-700" : "text-slate-900"
                }`}
              >
                {allAnomalies.length.toLocaleString()}
              </div>
            </div>
            <span className="rounded bg-red-50 px-2 py-0.5 font-mono text-[10px] font-medium text-red-700">
              {totalFlightsCount > 0
                ? `${((allAnomalies.length / totalFlightsCount) * 100).toFixed(1)}%`
                : "0%"}
            </span>
          </div>

          <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3.5 py-2.5">
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-slate-500">
                Active Model
              </div>
              <div className="truncate font-mono text-sm font-semibold text-slate-900">
                {metadata?.model_version ?? "Loading..."}
              </div>
            </div>
            <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
              {metadata?.status ?? "APPROVED"}
            </span>
          </div>

          <div className="col-span-2 flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 sm:col-span-1">
            <div>
              <div className="text-[11px] font-medium text-slate-500">
                Silhouette / PSI
              </div>
              <div className="font-mono text-sm font-semibold text-slate-900">
                {metadata ? metadata.silhouette_score.toFixed(3) : "—"}{" "}
                <span className="font-normal text-slate-400">/</span>{" "}
                {metadata ? metadata.psi_drift.toFixed(3) : "—"}
              </div>
            </div>
            <Activity className="h-4 w-4 text-slate-400" />
          </div>
        </section>

        {/* TAB 1: WIDE COMMAND RADAR + OPENSKY-STYLE INSPECTOR & FLIGHT DOCK */}
        {activeTab === "radar" && (
          <div className="space-y-5">
            {/* Hero Map Command Workspace */}
            <div
              ref={mapSectionRef}
              className="flex flex-col gap-3.5 xl:flex-row"
            >
              {/* Conditional Left Selected-Aircraft Inspector (appears on aircraft click, like OpenSky left panel) */}
              {selectedFlight && (
                <div className="w-full shrink-0 xl:h-[650px] xl:w-[310px]">
                  <AircraftInspector
                    flight={selectedFlight}
                    onClose={() => setSelectedFlight(null)}
                    onFocusMap={handleLocateFlight}
                  />
                </div>
              )}

              {/* Center Hero Map (stretches to fill full available width!) */}
              <div className="min-w-0 flex-1">
                <RadarMapClient
                  flights={mapFlights}
                  totalCount={totalFlightsCount}
                  scope={scope}
                  displayMode={displayMode}
                  onDisplayModeChange={setDisplayMode}
                  selectedFlight={selectedFlight}
                  onSelectFlight={setSelectedFlight}
                  onVisibleCountChange={setVisibleOnScreen}
                  jumpCommand={jumpCommand}
                />
              </div>

              {/* Right Airspace Explorer Dock (Search, Sector Jump, Phase Filter & Live Flight Table) */}
              <aside className="flex h-[520px] w-full shrink-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm xl:h-[650px] xl:w-[335px]">
                <div className="space-y-2.5 border-b border-slate-200 bg-slate-50/80 p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-900">
                      Live Traffic Directory
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-slate-500">
                      {dockFilteredFlights.length.toLocaleString()} matches
                    </span>
                  </div>

                  {/* Quick Region Jump Bar */}
                  <div className="flex flex-wrap gap-1">
                    {QUICK_SECTORS.map((sec) => (
                      <button
                        key={sec.label}
                        type="button"
                        onClick={() => handleQuickSector(sec)}
                        className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600 transition hover:border-blue-900/40 hover:bg-blue-50 hover:text-blue-900"
                      >
                        {sec.label}
                      </button>
                    ))}
                  </div>

                  {/* Callsign / Country / Hex Search */}
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                    <input
                      type="text"
                      value={dockSearch}
                      onChange={(e) => setDockSearch(e.target.value)}
                      placeholder="Search callsign, country or hex..."
                      className="w-full rounded-md border border-slate-300 bg-white py-1.5 pl-8 pr-7 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-900 focus:outline-none"
                    />
                    {dockSearch && (
                      <button
                        type="button"
                        onClick={() => setDockSearch("")}
                        className="absolute right-2 top-2 text-slate-400 hover:text-slate-700"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  {/* Phase / Anomaly Filter Pills */}
                  <div className="grid grid-cols-5 gap-1 text-center text-[10px] font-medium">
                    {(
                      [
                        { id: "all", label: "All" },
                        { id: "anomaly", label: "Alerts" },
                        { id: "cruise", label: "Cruise" },
                        { id: "climb", label: "Climb" },
                        { id: "approach", label: "Appr." },
                      ] as { id: DockPhaseFilter; label: string }[]
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setDockFilter(f.id)}
                        className={`rounded py-1 transition ${
                          dockFilter === f.id
                            ? "bg-blue-900 text-white"
                            : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Compact Scrollable Aviation Table (Alt in ft, Spd in kt, click to inspect) */}
                <div className="flex-1 overflow-y-auto">
                  <table className="w-full text-left text-[11px] tabular-nums">
                    <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-100 text-[10px] font-semibold uppercase tracking-wider text-slate-600">
                      <tr>
                        <th className="py-2 pl-3 pr-2">Callsign</th>
                        <th className="px-2 py-2">Country</th>
                        <th className="px-2 py-2 text-right">Alt (ft)</th>
                        <th className="py-2 pl-2 pr-3 text-right">Spd (kt)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {dockFilteredFlights.slice(0, 250).map((f) => {
                        const isSel = selectedFlight?.icao24 === f.icao24;
                        const dotColor = getPhaseColor(
                          f.flight_phase,
                          f.is_anomaly
                        );
                        return (
                          <tr
                            key={`${f.icao24}-${f.callsign}`}
                            onClick={() => handleLocateFlight(f)}
                            className={`cursor-pointer transition ${
                              isSel
                                ? "bg-blue-50 font-medium"
                                : "hover:bg-slate-50"
                            }`}
                          >
                            <td className="py-1.5 pl-3 pr-2 font-mono font-semibold text-slate-900">
                              <div className="flex items-center gap-1.5">
                                <span
                                  style={{ backgroundColor: dotColor }}
                                  className="inline-block h-2 w-2 shrink-0 rounded-full"
                                />
                                <span className="truncate">{f.callsign}</span>
                              </div>
                            </td>
                            <td className="max-w-[92px] truncate px-2 py-1.5 text-slate-600">
                              {f.origin_country}
                            </td>
                            <td className="px-2 py-1.5 text-right font-mono text-slate-800">
                              {metersToFeet(f.baro_altitude).toLocaleString()}
                            </td>
                            <td className="py-1.5 pl-2 pr-3 text-right font-mono text-slate-800">
                              {mpsToKnots(f.velocity)}
                            </td>
                          </tr>
                        );
                      })}
                      {dockFilteredFlights.length === 0 && (
                        <tr>
                          <td
                            colSpan={4}
                            className="px-4 py-8 text-center text-xs text-slate-400"
                          >
                            No flights match the current filter.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="border-t border-slate-200 bg-slate-50 px-3 py-1.5 text-[10px] text-slate-500">
                  Click any flight row to center map &amp; open airframe inspector
                </div>
              </aside>
            </div>

            {/* Organized, Paginated & Filterable Active Anomaly Alerts Queue (8 rows per page) */}
            <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-slate-900">
                      Active Kinematic Anomaly Queue
                    </h2>
                    <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] tabular-nums text-slate-700">
                      {filteredAnomalies.length.toLocaleString()} alerts
                    </span>
                  </div>
                  <p className="text-xs text-slate-500">
                    Paginated IsolationForest detections sorted by anomaly severity &middot; Click Locate to inspect on radar
                  </p>
                </div>

                {/* Alert Filters & Search */}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex rounded-md border border-slate-200 bg-slate-100 p-0.5 text-xs">
                    {(
                      [
                        { id: "all", label: "All" },
                        { id: "high", label: "High Severity" },
                        { id: "moderate", label: "Moderate" },
                      ] as { id: AlertSeverityFilter; label: string }[]
                    ).map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setAlertSeverity(s.id)}
                        className={`rounded px-2.5 py-1 text-[11px] font-medium transition ${
                          alertSeverity === s.id
                            ? "bg-white text-slate-900 shadow-sm"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>

                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                    <input
                      type="text"
                      value={alertSearch}
                      onChange={(e) => setAlertSearch(e.target.value)}
                      placeholder="Filter alerts..."
                      className="w-44 rounded-md border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-900 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {filteredAnomalies.length > 0 ? (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs tabular-nums">
                      <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                        <tr>
                          <th className="px-4 py-2.5">Severity</th>
                          <th className="px-4 py-2.5">Callsign</th>
                          <th className="px-4 py-2.5">Operator</th>
                          <th className="px-4 py-2.5">Country</th>
                          <th className="px-4 py-2.5">Flight Phase</th>
                          <th className="px-4 py-2.5">Altitude</th>
                          <th className="px-4 py-2.5">Groundspeed</th>
                          <th className="px-4 py-2.5">Vertical Rate</th>
                          <th className="px-4 py-2.5 text-right">Score</th>
                          <th className="px-4 py-2.5 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 bg-white">
                        {paginatedAnomalies.map((item) => {
                          const isCritical = item.anomaly_score < -0.05;
                          const fpm = mpsToFpm(item.vertical_rate);
                          return (
                            <tr
                              key={`${item.icao24}-${item.callsign}`}
                              className="hover:bg-slate-50"
                            >
                              <td className="px-4 py-2.5">
                                <span
                                  className={`inline-flex rounded border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                                    isCritical
                                      ? "border-red-300 bg-red-50 text-red-800"
                                      : "border-amber-300 bg-amber-50 text-amber-800"
                                  }`}
                                >
                                  {isCritical ? "High" : "Moderate"}
                                </span>
                              </td>
                              <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">
                                {item.callsign}{" "}
                                <span className="font-normal text-slate-400">
                                  ({item.icao24})
                                </span>
                              </td>
                              <td className="max-w-[160px] truncate px-4 py-2.5 text-slate-600">
                                {decodeOperatorFromCallsign(item.callsign)}
                              </td>
                              <td className="px-4 py-2.5 text-slate-700">
                                {item.origin_country}
                              </td>
                              <td className="px-4 py-2.5 text-slate-700">
                                {item.flight_phase}
                              </td>
                              <td className="px-4 py-2.5 font-mono text-slate-800">
                                {metersToFeet(item.baro_altitude).toLocaleString()} ft{" "}
                                <span className="text-slate-400">
                                  ({item.baro_altitude.toFixed(0)} m)
                                </span>
                              </td>
                              <td className="px-4 py-2.5 font-mono text-slate-800">
                                {mpsToKnots(item.velocity)} kt{" "}
                                <span className="text-slate-400">
                                  ({item.velocity.toFixed(0)} m/s)
                                </span>
                              </td>
                              <td className="px-4 py-2.5 font-mono text-slate-800">
                                {fpm > 0 ? `+${fpm.toLocaleString()}` : fpm.toLocaleString()}{" "}
                                ft/m
                              </td>
                              <td className="px-4 py-2.5 text-right font-mono font-semibold text-red-700">
                                {item.anomaly_score.toFixed(4)}
                              </td>
                              <td className="px-4 py-2.5 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleLocateFlight(item)}
                                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition hover:border-blue-900 hover:bg-blue-50 hover:text-blue-900"
                                >
                                  <Crosshair className="h-3 w-3" />
                                  Locate
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Clean Pagination Footer */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-2.5 text-xs text-slate-600 tabular-nums">
                    <div>
                      Showing{" "}
                      <span className="font-semibold text-slate-900">
                        {(safeAlertPage - 1) * ALERTS_PAGE_SIZE + 1}
                      </span>
                      &ndash;
                      <span className="font-semibold text-slate-900">
                        {Math.min(
                          safeAlertPage * ALERTS_PAGE_SIZE,
                          filteredAnomalies.length
                        )}
                      </span>{" "}
                      of{" "}
                      <span className="font-semibold text-slate-900">
                        {filteredAnomalies.length.toLocaleString()}
                      </span>{" "}
                      anomalies
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={safeAlertPage <= 1}
                        onClick={() =>
                          setAlertsPage((p) => Math.max(1, p - 1))
                        }
                        className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                        Previous
                      </button>
                      <span className="px-2 font-mono text-xs text-slate-700">
                        Page {safeAlertPage} of {totalAlertPages}
                      </span>
                      <button
                        type="button"
                        disabled={safeAlertPage >= totalAlertPages}
                        onClick={() =>
                          setAlertsPage((p) =>
                            Math.min(totalAlertPages, p + 1)
                          )
                        }
                        className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                      >
                        Next
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="p-5">
                  <div className="flex items-center gap-2.5 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
                    <span>
                      No kinematic anomalies match the selected filter in this sector.
                    </span>
                  </div>
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 2: MODEL & TELEMETRY ANALYTICS */}
        {activeTab === "analytics" && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
              <div className="rounded-lg border border-slate-200 bg-white p-4">
                <div className="text-xs font-medium text-slate-500">
                  Silhouette Score
                </div>
                <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900">
                  {metadata ? metadata.silhouette_score.toFixed(4) : "—"}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  Cluster Cohesion / Separation
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-4">
                <div className="text-xs font-medium text-slate-500">
                  Davies-Bouldin Index
                </div>
                <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900">
                  {metadata ? metadata.davies_bouldin.toFixed(4) : "—"}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  Lower Indicates Tighter Clusters
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-4">
                <div className="text-xs font-medium text-slate-500">
                  PSI Drift
                </div>
                <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900">
                  {metadata ? metadata.psi_drift.toFixed(4) : "0.0000"}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  Population Stability (q=5)
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-4">
                <div className="text-xs font-medium text-slate-500">
                  Training Sample Count
                </div>
                <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900">
                  {metadata?.n_samples ?? 0}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  Real ADS-B State Vectors
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-4">
                <div className="text-xs font-medium text-slate-500">
                  Optuna Best Params
                </div>
                <div className="mt-1 font-mono text-xs font-semibold tabular-nums text-slate-900">
                  KMeans k={metadata?.best_params?.kmeans?.k ?? "—"}
                </div>
                <div className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-600">
                  IF: n={metadata?.best_params?.isoforest?.n_estimators ?? "—"}, c=
                  {metadata?.best_params?.isoforest?.contamination ?? "—"}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <h3 className="text-sm font-semibold text-slate-900">
                  Barometric Altitude vs. Velocity
                </h3>
                <p className="mb-4 text-xs text-slate-500">
                  Kinematic flight envelope segmented by unsupervised KMeans phases &amp; anomalies
                </p>
                <div className="h-[380px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <ScatterChart
                      margin={{ top: 10, right: 20, bottom: 20, left: 10 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis
                        type="number"
                        dataKey="velocity"
                        name="Velocity"
                        unit=" m/s"
                        stroke="#475569"
                        fontSize={11}
                      />
                      <YAxis
                        type="number"
                        dataKey="baro_altitude"
                        name="Altitude"
                        unit=" m"
                        stroke="#475569"
                        fontSize={11}
                      />
                      <Tooltip
                        cursor={{ strokeDasharray: "3 3" }}
                        contentStyle={{
                          backgroundColor: "#FFFFFF",
                          borderColor: "#CBD5E1",
                          color: "#0F172A",
                          borderRadius: "0.375rem",
                          fontSize: "12px",
                        }}
                      />
                      <Legend
                        wrapperStyle={{ fontSize: "12px", color: "#334155" }}
                      />
                      <Scatter
                        name="Cruising"
                        data={scatterGroups.cruising}
                        fill="#1D4ED8"
                      />
                      <Scatter
                        name="Climb / Transition"
                        data={scatterGroups.transition}
                        fill="#D97706"
                      />
                      <Scatter
                        name="Low-Altitude / Approach"
                        data={scatterGroups.approach}
                        fill="#0F766E"
                      />
                      <Scatter
                        name="Anomaly"
                        data={scatterGroups.anomalies}
                        fill="#DC2626"
                      />
                    </ScatterChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <h3 className="text-sm font-semibold text-slate-900">
                  Anomaly Score Distribution
                </h3>
                <p className="mb-4 text-xs text-slate-500">
                  IsolationForest decision function scores (&lt; 0.00 indicates anomalous kinematics)
                </p>
                <div className="h-[380px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={scoreHistogram}
                      margin={{ top: 10, right: 20, bottom: 20, left: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis dataKey="range" stroke="#475569" fontSize={11} />
                      <YAxis
                        allowDecimals={false}
                        stroke="#475569"
                        fontSize={11}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#FFFFFF",
                          borderColor: "#CBD5E1",
                          color: "#0F172A",
                          borderRadius: "0.375rem",
                          fontSize: "12px",
                        }}
                      />
                      <Bar
                        dataKey="count"
                        name="Aircraft Count"
                        radius={[3, 3, 0, 0]}
                      >
                        {scoreHistogram.map((entry, idx) => (
                          <Cell
                            key={`bin-${idx}`}
                            fill={entry.isAnomalyZone ? "#DC2626" : "#1D4ED8"}
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: MLOPS & CI/CD GOVERNANCE */}
        {activeTab === "mlops" && (
          <div className="space-y-6">
            <div className="rounded-lg border border-slate-200 bg-white p-5">
              <h2 className="text-sm font-semibold text-slate-900 sm:text-base">
                Automated Cloud MLOps Architecture
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                Continuous ADS-B telemetry ingestion, hyperparameter optimization, quality gating, and cloud deployment
              </p>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-5">
                {[
                  {
                    step: "1. OpenSky ADS-B",
                    desc: "Real-time Peru & Worldwide state vectors via OAuth2 / REST",
                  },
                  {
                    step: "2. GitHub Actions",
                    desc: "Scheduled ingestion every 2h & automated retraining every 6h",
                  },
                  {
                    step: "3. Neon PostgreSQL",
                    desc: "Persistent telemetry store, anomaly alerts & model run registry",
                  },
                  {
                    step: "4. Optuna + Pytest",
                    desc: "15-trial tuning, PSI drift check & Silhouette >= 0.25 gate",
                  },
                  {
                    step: "5. Render + Vercel",
                    desc: "FastAPI inference microservice & Next.js aeronautical portal",
                  },
                ].map((node) => (
                  <div
                    key={node.step}
                    className="rounded-md border border-slate-200 bg-slate-50 p-3.5"
                  >
                    <div className="text-xs font-semibold text-blue-900">
                      {node.step}
                    </div>
                    <div className="mt-1 text-xs leading-relaxed text-slate-600">
                      {node.desc}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <h3 className="text-sm font-semibold text-slate-900">
                  Silhouette Score Evolution
                </h3>
                <p className="mb-4 text-xs text-slate-500">
                  Historical clustering quality across automated retraining runs (Gate: 0.25)
                </p>
                <div className="h-[280px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={chronologicalRuns}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis
                        dataKey="runLabel"
                        stroke="#475569"
                        fontSize={11}
                      />
                      <YAxis domain={[0, 1]} stroke="#475569" fontSize={11} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#FFFFFF",
                          borderColor: "#CBD5E1",
                          color: "#0F172A",
                          borderRadius: "0.375rem",
                          fontSize: "12px",
                        }}
                      />
                      <ReferenceLine
                        y={0.25}
                        stroke="#D97706"
                        strokeDasharray="4 4"
                        label={{
                          value: "Gate 0.25",
                          fill: "#B45309",
                          fontSize: 11,
                        }}
                      />
                      <Line
                        type="monotone"
                        dataKey="silhouette_score"
                        name="Silhouette Score"
                        stroke="#1D4ED8"
                        strokeWidth={2}
                        dot={{ r: 3.5, fill: "#1D4ED8" }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <h3 className="text-sm font-semibold text-slate-900">
                  PSI Drift Evolution
                </h3>
                <p className="mb-4 text-xs text-slate-500">
                  Population Stability Index across chronological telemetry windows (q=5 quantiles)
                </p>
                <div className="h-[280px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={chronologicalRuns}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis
                        dataKey="runLabel"
                        stroke="#475569"
                        fontSize={11}
                      />
                      <YAxis stroke="#475569" fontSize={11} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#FFFFFF",
                          borderColor: "#CBD5E1",
                          color: "#0F172A",
                          borderRadius: "0.375rem",
                          fontSize: "12px",
                        }}
                      />
                      <Line
                        type="monotone"
                        dataKey="psi_drift"
                        name="PSI Drift"
                        stroke="#0F766E"
                        strokeWidth={2}
                        dot={{ r: 3.5, fill: "#0F766E" }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>

            <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
              <div className="border-b border-slate-200 px-5 py-4">
                <h3 className="text-sm font-semibold text-slate-900">
                  Model Training Governance Registry
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs tabular-nums">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-600">
                    <tr>
                      <th className="px-5 py-3">Run ID</th>
                      <th className="px-4 py-3">Trained At (UTC)</th>
                      <th className="px-4 py-3">Samples</th>
                      <th className="px-4 py-3">Silhouette</th>
                      <th className="px-4 py-3">Davies-Bouldin</th>
                      <th className="px-4 py-3">Anomaly Rate</th>
                      <th className="px-4 py-3">PSI Drift</th>
                      <th className="px-5 py-3 text-right">Gate Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 bg-white">
                    {(metrics?.model_runs ?? []).map((run) => (
                      <tr key={run.id} className="hover:bg-slate-50">
                        <td className="px-5 py-3 font-mono font-semibold text-slate-900">
                          #{run.id}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-600">
                          {run.trained_at
                            ? new Date(run.trained_at)
                                .toISOString()
                                .replace("T", " ")
                                .slice(0, 19)
                            : "—"}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-800">
                          {run.n_samples}
                        </td>
                        <td className="px-4 py-3 font-mono font-medium text-slate-900">
                          {run.silhouette_score.toFixed(4)}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-700">
                          {run.davies_bouldin.toFixed(4)}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-700">
                          {(run.anomaly_rate * 100).toFixed(2)}%
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-700">
                          {run.psi_drift.toFixed(4)}
                        </td>
                        <td className="px-5 py-3 text-right">
                          <span
                            className={`rounded border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                              run.status === "APPROVED"
                                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                : "border-red-200 bg-red-50 text-red-800"
                            }`}
                          >
                            {run.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* ON-DEMAND MODAL: Test Custom Flight Telemetry Simulator */}
      {showSimulatorModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs"
          onClick={() => setShowSimulatorModal(false)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <Sliders className="h-4 w-4 text-blue-900" />
                <h2 className="text-sm font-semibold text-slate-900">
                  Test Custom Flight Telemetry
                </h2>
              </div>
              <div className="flex items-center gap-2">
                <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10px] text-slate-600">
                  POST /predict
                </span>
                <button
                  type="button"
                  onClick={() => setShowSimulatorModal(false)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="mt-4 space-y-4">
              <div>
                <div className="mb-1.5 text-xs font-medium text-slate-500">
                  Reference Flight Profiles
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => applyPreset("normal")}
                    className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                  >
                    Normal Cruise
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPreset("extreme")}
                    className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                  >
                    Extreme Dive Anomaly
                  </button>
                </div>
              </div>

              <div className="space-y-3 tabular-nums">
                <div>
                  <div className="mb-1 flex justify-between text-xs">
                    <span className="text-slate-600">Barometric Altitude</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {simAltitude} m ({metersToFeet(simAltitude).toLocaleString()} ft)
                    </span>
                  </div>
                  <input
                    type="range"
                    min={100}
                    max={14000}
                    step={50}
                    value={simAltitude}
                    onChange={(e) => setSimAltitude(Number(e.target.value))}
                    className="w-full accent-blue-900"
                  />
                </div>

                <div>
                  <div className="mb-1 flex justify-between text-xs">
                    <span className="text-slate-600">Ground Velocity</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {simVelocity} m/s ({mpsToKnots(simVelocity)} kt)
                    </span>
                  </div>
                  <input
                    type="range"
                    min={40}
                    max={400}
                    step={5}
                    value={simVelocity}
                    onChange={(e) => setSimVelocity(Number(e.target.value))}
                    className="w-full accent-blue-900"
                  />
                </div>

                <div>
                  <div className="mb-1 flex justify-between text-xs">
                    <span className="text-slate-600">Vertical Rate</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {simVerticalRate > 0 ? `+${simVerticalRate}` : simVerticalRate}{" "}
                      m/s ({mpsToFpm(simVerticalRate).toLocaleString()} ft/min)
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-50}
                    max={50}
                    step={1}
                    value={simVerticalRate}
                    onChange={(e) => setSimVerticalRate(Number(e.target.value))}
                    className="w-full accent-blue-900"
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={() => runSimulation()}
                disabled={simLoading}
                className="w-full rounded-md bg-blue-900 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-blue-800 disabled:opacity-50"
              >
                {simLoading ? "Evaluating..." : "Evaluate Telemetry"}
              </button>

              {simError && (
                <div className="rounded-md border border-red-200 bg-red-50 p-2.5 text-xs text-red-800">
                  {simError}
                </div>
              )}

              <div
                className={`rounded-lg border p-3.5 ${
                  !simResult
                    ? "border-slate-200 bg-slate-50 text-slate-600"
                    : simResult.verdict === "ANOMALY"
                    ? "border-red-200 bg-red-50 text-red-900"
                    : "border-emerald-200 bg-emerald-50 text-emerald-900"
                }`}
              >
                <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider opacity-75">
                  Model Inference Verdict
                </div>
                {simResult ? (
                  <div className="space-y-1.5 tabular-nums">
                    <div className="flex items-center justify-between">
                      <span className="text-xs opacity-80">Classification</span>
                      <span
                        className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-semibold ${
                          simResult.verdict === "ANOMALY"
                            ? "border-red-300 bg-white text-red-800"
                            : "border-emerald-300 bg-white text-emerald-800"
                        }`}
                      >
                        {simResult.verdict === "ANOMALY" ? (
                          <AlertTriangle className="h-3.5 w-3.5 text-red-700" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />
                        )}
                        {simResult.verdict}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="opacity-80">Flight Phase</span>
                      <span className="font-semibold">
                        {simResult.flight_phase}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="opacity-80">Anomaly Score</span>
                      <span className="font-mono font-semibold">
                        {simResult.anomaly_score.toFixed(4)}
                      </span>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-slate-600">
                    Choose a reference profile or adjust the sliders and click{" "}
                    <span className="font-medium text-slate-900">
                      Evaluate Telemetry
                    </span>
                    .
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
