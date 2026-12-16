"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import { HelpCircle, Layers, Map as MapIcon, X } from "lucide-react";
import { MapContainer, TileLayer, useMap } from "react-leaflet";
import {
  FlightTelemetry,
  RadarScope,
  getPhaseColor,
  metersToFeet,
  mpsToKnots,
} from "@/types/radar";

export type MapDisplayMode = "summary" | "full";
export type BasemapStyle = "topo" | "light" | "satellite";

export interface MapJumpCommand {
  lat: number;
  lon: number;
  zoom: number;
  nonce: number;
}

interface RadarMapProps {
  flights: FlightTelemetry[];
  totalCount: number;
  scope: RadarScope;
  displayMode: MapDisplayMode;
  onDisplayModeChange: (mode: MapDisplayMode) => void;
  selectedFlight: FlightTelemetry | null;
  onSelectFlight: (flight: FlightTelemetry | null) => void;
  onVisibleCountChange?: (count: number) => void;
  jumpCommand?: MapJumpCommand | null;
}

interface ProjectedAircraft {
  flight: FlightTelemetry;
  x: number;
  y: number;
  hitRadius: number;
}

const SCOPE_VIEW: Record<RadarScope, { center: [number, number]; zoom: number }> = {
  peru: { center: [-9.5, -75.0], zoom: 5 },
  world: { center: [22.0, -10.0], zoom: 2 },
};

const AIRCRAFT_SVG_PATH =
  "M21 16v-2l-8-5V3.5C13 2.67 12.33 2 11.5 2S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z";

function MapBridge({
  scope,
  jumpCommand,
  onMapReady,
}: {
  scope: RadarScope;
  jumpCommand?: MapJumpCommand | null;
  onMapReady: (map: L.Map) => void;
}) {
  const map = useMap();

  useEffect(() => {
    onMapReady(map);
  }, [map, onMapReady]);

  useEffect(() => {
    const target = SCOPE_VIEW[scope];
    map.setView(target.center, target.zoom, { animate: true });
  }, [map, scope]);

  useEffect(() => {
    if (!jumpCommand) return;
    map.flyTo([jumpCommand.lat, jumpCommand.lon], jumpCommand.zoom, {
      duration: 0.9,
    });
  }, [map, jumpCommand]);

  return null;
}

export default function RadarMap({
  flights,
  totalCount,
  scope,
  displayMode,
  onDisplayModeChange,
  selectedFlight,
  onSelectFlight,
  onVisibleCountChange,
  jumpCommand,
}: RadarMapProps) {
  const initialView = SCOPE_VIEW[scope];
  const [mapInstance, setMapInstance] = useState<L.Map | null>(null);
  const [basemap, setBasemap] = useState<BasemapStyle>("topo");
  const [hoveredInfo, setHoveredInfo] = useState<{
    flight: FlightTelemetry;
    x: number;
    y: number;
  } | null>(null);
  const [showModeHelp, setShowModeHelp] = useState<boolean>(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const projectedRef = useRef<ProjectedAircraft[]>([]);
  const planePathRef = useRef<Path2D | null>(null);
  const lastReportedVisibleRef = useRef<number>(-1);

  // Order flights so normal traffic draws first and anomalies always render on top
  const orderedFlights = useMemo(() => {
    const normals: FlightTelemetry[] = [];
    const anomalies: FlightTelemetry[] = [];
    for (let i = 0; i < flights.length; i++) {
      if (flights[i].is_anomaly) anomalies.push(flights[i]);
      else normals.push(flights[i]);
    }
    return [...normals, ...anomalies];
  }, [flights]);

  const selectedIcao = selectedFlight?.icao24 ?? null;

  const drawCanvas = useCallback(() => {
    const map = mapInstance;
    const canvas = canvasRef.current;
    if (!map || !canvas) return;

    if (!planePathRef.current && typeof Path2D !== "undefined") {
      planePathRef.current = new Path2D(AIRCRAFT_SVG_PATH);
    }
    const planePath = planePathRef.current;
    if (!planePath) return;

    const size = map.getSize();
    const width = size.x;
    const height = size.y;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;

    if (
      canvas.width !== Math.floor(width * dpr) ||
      canvas.height !== Math.floor(height * dpr)
    ) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const zoom = map.getZoom();
    const baseNormalSize =
      zoom <= 2 ? 12 : zoom === 3 ? 13.5 : zoom === 4 ? 15.5 : zoom <= 6 ? 19 : 22;
    const baseAnomalySize =
      zoom <= 2 ? 14.5 : zoom === 3 ? 16.5 : zoom === 4 ? 19 : zoom <= 6 ? 23 : 26;

    const offsets = zoom <= 3 ? [-360, 0, 360] : [0];
    const projected: ProjectedAircraft[] = [];
    const visibleIcaos = new Set<string>();

    const outlineColor = basemap === "satellite" ? "#0f172a" : "#ffffff";
    const strokeScreenPx = zoom <= 3 ? 0.65 : 0.95;

    for (let i = 0; i < orderedFlights.length; i++) {
      const flight = orderedFlights[i];
      const isAnom = flight.is_anomaly;
      const isSelected = selectedIcao === flight.icao24;
      const iconPx = isSelected
        ? baseAnomalySize + 4
        : isAnom
        ? baseAnomalySize
        : baseNormalSize;
      const scale = iconPx / 24;
      const headingRad =
        ((Number.isFinite(flight.true_track) ? flight.true_track : 0) * Math.PI) /
        180;
      const color = getPhaseColor(flight.flight_phase, isAnom);

      for (let o = 0; o < offsets.length; o++) {
        const pt = map.latLngToContainerPoint([
          flight.latitude,
          flight.longitude + offsets[o],
        ]);

        if (pt.x < -20 || pt.x > width + 20 || pt.y < -20 || pt.y > height + 20) {
          continue;
        }

        if (pt.x >= 0 && pt.x <= width && pt.y >= 0 && pt.y <= height) {
          visibleIcaos.add(flight.icao24);
        }

        // Selected aircraft target reticle
        if (isSelected) {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, iconPx * 0.85, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(30, 58, 138, 0.16)";
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = "#1E3A8A";
          ctx.stroke();
        } else if (isAnom && zoom >= 4) {
          // Subtle anomaly ring at regional/continental zoom (avoids big overlapping blobs at zoom 2)
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, iconPx * 0.6, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(220, 38, 38, 0.10)";
          ctx.fill();
          ctx.lineWidth = 1.1;
          ctx.strokeStyle = "rgba(220, 38, 38, 0.5)";
          ctx.stroke();
        }

        ctx.save();
        ctx.translate(pt.x, pt.y);
        ctx.rotate(headingRad);
        ctx.scale(scale, scale);
        ctx.translate(-11.5, -12);

        ctx.fillStyle = color;
        ctx.fill(planePath);

        ctx.lineWidth = strokeScreenPx / scale;
        ctx.strokeStyle = outlineColor;
        ctx.lineJoin = "round";
        ctx.stroke(planePath);
        ctx.restore();

        projected.push({
          flight,
          x: pt.x,
          y: pt.y,
          hitRadius: Math.max(iconPx * 0.65, 9),
        });
      }
    }

    projectedRef.current = projected;
    if (
      onVisibleCountChange &&
      lastReportedVisibleRef.current !== visibleIcaos.size
    ) {
      lastReportedVisibleRef.current = visibleIcaos.size;
      onVisibleCountChange(visibleIcaos.size);
    }
  }, [mapInstance, orderedFlights, selectedIcao, basemap, onVisibleCountChange]);

  useEffect(() => {
    const map = mapInstance;
    if (!map) return;

    let rafId: number | null = null;
    const scheduleDraw = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        drawCanvas();
        rafId = null;
      });
    };

    drawCanvas();

    map.on("move zoom viewreset resize moveend zoomend", scheduleDraw);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      map.off("move zoom viewreset resize moveend zoomend", scheduleDraw);
    };
  }, [mapInstance, drawCanvas]);

  useEffect(() => {
    const map = mapInstance;
    if (!map) return;

    const findHit = (pt: L.Point): ProjectedAircraft | null => {
      const list = projectedRef.current;
      let best: ProjectedAircraft | null = null;
      let bestDistSq = Infinity;

      for (let i = list.length - 1; i >= 0; i--) {
        const item = list[i];
        const dx = pt.x - item.x;
        const dy = pt.y - item.y;
        const distSq = dx * dx + dy * dy;
        const maxSq = item.hitRadius * item.hitRadius;
        if (distSq <= maxSq) {
          if (item.flight.is_anomaly) {
            return item;
          }
          if (distSq < bestDistSq) {
            best = item;
            bestDistSq = distSq;
          }
        }
      }
      return best;
    };

    const handleMouseMove = (e: L.LeafletMouseEvent) => {
      const hit = findHit(e.containerPoint);
      const container = map.getContainer();
      if (hit) {
        container.style.cursor = "pointer";
        setHoveredInfo({ flight: hit.flight, x: hit.x, y: hit.y });
      } else {
        container.style.cursor = "";
        setHoveredInfo(null);
      }
    };

    const handleClick = (e: L.LeafletMouseEvent) => {
      const hit = findHit(e.containerPoint);
      if (hit) {
        onSelectFlight(hit.flight);
        setHoveredInfo(null);
      }
    };

    const handleMouseOut = () => {
      setHoveredInfo(null);
      map.getContainer().style.cursor = "";
    };

    map.on("mousemove", handleMouseMove);
    map.on("click", handleClick);
    map.on("mouseout", handleMouseOut);

    return () => {
      map.off("mousemove", handleMouseMove);
      map.off("click", handleClick);
      map.off("mouseout", handleMouseOut);
    };
  }, [mapInstance, onSelectFlight]);

  return (
    <div className="relative h-[650px] min-h-[650px] w-full overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
      <MapContainer
        center={initialView.center}
        zoom={initialView.zoom}
        minZoom={2}
        maxZoom={12}
        worldCopyJump={true}
        scrollWheelZoom={true}
        className="h-full w-full z-0"
      >
        {basemap === "topo" && (
          <TileLayer
            key="esri-topo"
            attribution="Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ, TomTom, Intermap, USGS"
            url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}"
          />
        )}

        {basemap === "light" && (
          <>
            <TileLayer
              key="esri-light-base"
              attribution="Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ"
              url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}"
            />
            <TileLayer
              key="esri-light-ref"
              attribution="Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ"
              url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}"
              zIndex={200}
            />
          </>
        )}

        {basemap === "satellite" && (
          <>
            <TileLayer
              key="esri-sat-base"
              attribution="Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics"
              url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
            />
            <TileLayer
              key="esri-sat-ref"
              attribution="Tiles &copy; Esri"
              url="https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}"
              zIndex={200}
            />
          </>
        )}

        <MapBridge
          scope={scope}
          jumpCommand={jumpCommand}
          onMapReady={setMapInstance}
        />
      </MapContainer>

      {/* Hardware-Accelerated HTML5 Canvas Aircraft Layer */}
      <canvas
        ref={canvasRef}
        className="pointer-events-none absolute inset-0 z-[410]"
      />

      {/* Instant Hover Telemetry Tag */}
      {hoveredInfo && (
        <div
          style={{
            left: Math.min(Math.max(hoveredInfo.x + 14, 12), 680),
            top: Math.max(hoveredInfo.y - 38, 12),
          }}
          className="pointer-events-none absolute z-[520] flex items-center gap-2 rounded-md border border-slate-300 bg-white/95 px-2.5 py-1.5 text-[11px] text-slate-900 shadow-md backdrop-blur-sm tabular-nums"
        >
          <span className="font-mono font-bold">{hoveredInfo.flight.callsign}</span>
          <span className="text-slate-400">&middot;</span>
          <span className="text-slate-600">{hoveredInfo.flight.origin_country}</span>
          <span className="text-slate-400">&middot;</span>
          <span className="font-mono text-slate-800">
            {metersToFeet(hoveredInfo.flight.baro_altitude).toLocaleString()} ft
          </span>
          <span className="text-slate-400">&middot;</span>
          <span className="font-mono text-slate-800">
            {mpsToKnots(hoveredInfo.flight.velocity)} kt
          </span>
          {hoveredInfo.flight.is_anomaly && (
            <span className="rounded border border-red-200 bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">
              ANOMALY
            </span>
          )}
        </div>
      )}

      {/* Top-Right Floating Controls: Basemap Switcher + Summary/Full Render Mode + ? Guide */}
      <div className="absolute right-3 top-3 z-[510] flex flex-col items-end gap-2">
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {/* Cartographic Basemap Style Selector */}
          <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 p-1 shadow-sm backdrop-blur-sm">
            <MapIcon className="ml-1.5 mr-0.5 hidden h-3.5 w-3.5 text-slate-400 sm:block" />
            <div className="inline-flex rounded-md bg-slate-100 p-0.5 text-xs">
              {(
                [
                  { id: "topo", label: "Topo" },
                  { id: "light", label: "Light" },
                  { id: "satellite", label: "Satellite" },
                ] as { id: BasemapStyle; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setBasemap(opt.id)}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition ${
                    basemap === opt.id
                      ? "bg-white text-slate-900 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Summary vs Full Density Toggle + ? */}
          <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white/95 p-1 shadow-sm backdrop-blur-sm">
            <div className="hidden items-center gap-1 pl-1.5 text-[11px] font-medium text-slate-500 sm:flex">
              <Layers className="h-3.5 w-3.5 text-slate-400" />
            </div>

            <div className="inline-flex rounded-md bg-slate-100 p-0.5 tabular-nums">
              <button
                type="button"
                onClick={() => onDisplayModeChange("summary")}
                className={`rounded px-2.5 py-1 text-[11px] font-medium transition ${
                  displayMode === "summary"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Summary
              </button>
              <button
                type="button"
                onClick={() => onDisplayModeChange("full")}
                className={`rounded px-2.5 py-1 text-[11px] font-medium transition ${
                  displayMode === "full"
                    ? "bg-blue-900 text-white shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Full ({totalCount.toLocaleString()})
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowModeHelp((prev) => !prev)}
              aria-label="Explain Summary vs Full Map Modes"
              title="About Summary vs Full rendering modes"
              className={`flex h-6 w-6 items-center justify-center rounded-md border text-xs transition ${
                showModeHelp
                  ? "border-blue-900 bg-blue-50 text-blue-900"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900"
              }`}
            >
              <HelpCircle className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {showModeHelp && (
          <div className="w-80 rounded-lg border border-slate-200 bg-white p-4 text-xs text-slate-700 shadow-lg sm:w-96">
            <div className="mb-2 flex items-center justify-between border-b border-slate-100 pb-2">
              <span className="font-semibold text-slate-900">
                Map Density Modes &amp; Telemetry Filtering
              </span>
              <button
                type="button"
                onClick={() => setShowModeHelp(false)}
                className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="space-y-2.5 leading-relaxed">
              <div>
                <span className="font-semibold text-blue-900">
                  Zero Extra API Credits:
                </span>{" "}
                Switching between <em>Summary</em> and <em>Full</em> filters the
                dataset already cached in browser memory. It triggers{" "}
                <strong>0 network requests</strong> and spends{" "}
                <strong>0 OpenSky API credits</strong>.
              </div>

              <div>
                <span className="font-semibold text-slate-900">
                  Summary Mode (~1,200 tracks):
                </span>{" "}
                Preserves <strong>100% of top detected anomalies</strong> plus a
                spatially balanced sample across all longitudes. Best for clean
                cluster readability without icon overlap in congested hubs.
              </div>

              <div>
                <span className="font-semibold text-slate-900">
                  Full Mode (100% airborne):
                </span>{" "}
                Draws every valid airborne aircraft ({totalCount.toLocaleString()}{" "}
                tracks) on a single HTML5 Canvas layer at 60 FPS. Click any aircraft
                to open its full telemetry &amp; airframe inspector.
              </div>

              <div className="rounded border border-slate-200 bg-slate-50 p-2 text-[11px] text-slate-600">
                <strong>Note vs. Raw ADS-B Maps:</strong> Aircraft parked on
                runways (<code>on_ground = true</code>) or missing barometric
                altitude / vertical rate are excluded so IsolationForest only
                evaluates real airborne kinematics.
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Bottom-Left Floating Phase Legend */}
      <div className="pointer-events-none absolute bottom-3 left-3 z-[500] rounded-lg border border-slate-200 bg-white/95 px-3 py-2 text-[11px] text-slate-700 shadow-sm backdrop-blur-sm">
        <div className="mb-1 flex items-center justify-between gap-4 text-[10px] font-semibold uppercase tracking-wider text-slate-500 tabular-nums">
          <span>ML Flight Phase</span>
          <span className="text-slate-500">
            Click any aircraft to inspect
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
          <div className="flex items-center gap-1.5">
            <span className="inline-flex h-2.5 w-2.5 rounded-full bg-[#DC2626]"></span>
            <span className="font-semibold text-red-800">Anomaly</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#1D4ED8]"></span>
            <span className="text-slate-700">Cruising</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#D97706]"></span>
            <span className="text-slate-700">Climb / Descent</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#0F766E]"></span>
            <span className="text-slate-700">Low-Alt / Approach</span>
          </div>
        </div>
      </div>
    </div>
  );
}
