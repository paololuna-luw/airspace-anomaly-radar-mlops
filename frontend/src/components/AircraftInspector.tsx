"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Compass,
  Crosshair,
  Gauge,
  Radio,
  X,
} from "lucide-react";
import {
  FlightTelemetry,
  decodeOperatorFromCallsign,
  headingToCardinal,
  metersToFeet,
  metersToFlightLevel,
  mpsToFpm,
  mpsToKmh,
  mpsToKnots,
} from "@/types/radar";

interface AircraftInspectorProps {
  flight: FlightTelemetry;
  onClose: () => void;
  onFocusMap: (flight: FlightTelemetry) => void;
}

interface PlanePhoto {
  src: string;
  photographer: string;
  link?: string;
}

export default function AircraftInspector({
  flight,
  onClose,
  onFocusMap,
}: AircraftInspectorProps) {
  const [photo, setPhoto] = useState<PlanePhoto | null>(null);
  const [photoLoading, setPhotoLoading] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    const hex = (flight.icao24 || "").trim().toLowerCase();
    if (!hex) {
      setPhoto(null);
      return;
    }

    setPhotoLoading(true);
    setPhoto(null);

    fetch(`https://api.planespotters.net/pub/photos/hex/${hex}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active) return;
        const first = data?.photos?.[0];
        const imgUrl =
          first?.thumbnail_large?.src || first?.thumbnail?.src || null;
        if (imgUrl) {
          setPhoto({
            src: imgUrl,
            photographer: first?.photographer || "Planespotters.net",
            link: first?.link,
          });
        } else {
          setPhoto(null);
        }
      })
      .catch(() => {
        if (active) setPhoto(null);
      })
      .finally(() => {
        if (active) setPhotoLoading(false);
      });

    return () => {
      active = false;
    };
  }, [flight.icao24]);

  const operator = decodeOperatorFromCallsign(flight.callsign);
  const baroFt = metersToFeet(flight.baro_altitude);
  const geoM = flight.geo_altitude ?? flight.baro_altitude;
  const geoFt = metersToFeet(geoM);
  const flightLevel = metersToFlightLevel(flight.baro_altitude);
  const knots = mpsToKnots(flight.velocity);
  const kmh = mpsToKmh(flight.velocity);
  const fpm = mpsToFpm(flight.vertical_rate);
  const trackDeg = Number.isFinite(flight.true_track) ? flight.true_track : 0;
  const cardinal = headingToCardinal(trackDeg);

  // Normalize score roughly into [-0.25, +0.25] -> [0%, 100%] safety gauge
  const scorePct = Math.min(
    100,
    Math.max(0, Math.round(((flight.anomaly_score + 0.25) / 0.5) * 100))
  );

  return (
    <aside className="flex h-full flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
      {/* Top Identification Bar */}
      <div className="flex items-start justify-between border-b border-slate-200 bg-slate-50 px-3.5 py-2.5">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-base font-bold tracking-tight text-slate-900">
              {flight.callsign}
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                flight.is_anomaly
                  ? "border-red-200 bg-red-50 text-red-800"
                  : "border-emerald-200 bg-emerald-50 text-emerald-800"
              }`}
            >
              {flight.is_anomaly ? (
                <AlertTriangle className="h-3 w-3 text-red-700" />
              ) : (
                <CheckCircle2 className="h-3 w-3 text-emerald-700" />
              )}
              {flight.verdict}
            </span>
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-slate-500">
            Hex: <span className="uppercase text-slate-700">{flight.icao24}</span>{" "}
            &middot; {flight.origin_country}
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onFocusMap(flight)}
            title="Center aircraft on map"
            className="rounded border border-slate-200 bg-white p-1.5 text-slate-600 transition hover:bg-slate-100 hover:text-blue-900"
          >
            <Crosshair className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Close inspector"
            className="rounded border border-slate-200 bg-white p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Scrollable Telemetry Content */}
      <div className="flex-1 space-y-3.5 overflow-y-auto p-3.5 text-xs">
        {/* Aircraft Photograph (Planespotters Public API by ICAO24 Hex) */}
        <div className="overflow-hidden rounded-md border border-slate-200 bg-slate-100">
          {photoLoading ? (
            <div className="flex h-36 items-center justify-center text-[11px] text-slate-500">
              Querying airframe photo registry...
            </div>
          ) : photo ? (
            <div className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={photo.src}
                alt={`Aircraft ${flight.callsign}`}
                className="h-36 w-full object-cover"
              />
              <div className="flex items-center justify-between bg-slate-900/75 px-2.5 py-1 text-[10px] text-slate-200">
                <span className="truncate">&copy; {photo.photographer}</span>
                {photo.link && (
                  <a
                    href={photo.link}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-2 underline hover:text-white"
                  >
                    Source
                  </a>
                )}
              </div>
            </div>
          ) : (
            <div className="flex h-28 flex-col items-center justify-center gap-1 text-slate-400">
              <Camera className="h-5 w-5" />
              <span className="text-[11px]">No registered airframe photo</span>
            </div>
          )}
        </div>

        {/* Operator & Airframe Summary */}
        <div className="rounded-md border border-slate-200 bg-slate-50/70 px-3 py-2">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Operator &amp; Registration
          </div>
          <div className="mt-0.5 font-medium text-slate-900">{operator}</div>
          <div className="text-[11px] text-slate-500">
            State of Registry: {flight.origin_country}
          </div>
        </div>

        {/* Section 1: Spatial & Kinematics (Dual Aviation + SI Metric) */}
        <div>
          <div className="mb-1.5 flex items-center gap-1.5 border-b border-slate-200 pb-1 text-[10px] font-semibold uppercase tracking-wider text-blue-900">
            <Compass className="h-3.5 w-3.5" />
            <span>Spatial &amp; Kinematics</span>
          </div>
          <div className="divide-y divide-slate-100 tabular-nums">
            <div className="flex justify-between py-1.5">
              <span className="text-slate-500">Groundspeed</span>
              <span className="text-right font-mono text-slate-900">
                <strong>{knots} kt</strong>{" "}
                <span className="text-slate-500">
                  ({flight.velocity.toFixed(1)} m/s &middot; {kmh} km/h)
                </span>
              </span>
            </div>
            <div className="flex justify-between py-1.5">
              <span className="text-slate-500">Baro. Altitude</span>
              <span className="text-right font-mono text-slate-900">
                <strong>{baroFt.toLocaleString()} ft</strong>{" "}
                <span className="text-slate-500">
                  ({flightLevel} &middot; {flight.baro_altitude.toFixed(0)} m)
                </span>
              </span>
            </div>
            <div className="flex justify-between py-1.5">
              <span className="text-slate-500">WGS84 Altitude</span>
              <span className="text-right font-mono text-slate-900">
                {geoFt.toLocaleString()} ft{" "}
                <span className="text-slate-500">({geoM.toFixed(0)} m)</span>
              </span>
            </div>
            <div className="flex justify-between py-1.5">
              <span className="text-slate-500">Vertical Rate</span>
              <span className="text-right font-mono text-slate-900">
                <strong>
                  {fpm > 0 ? `+${fpm.toLocaleString()}` : fpm.toLocaleString()} ft/min
                </strong>{" "}
                <span className="text-slate-500">
                  ({flight.vertical_rate > 0 ? "+" : ""}
                  {flight.vertical_rate.toFixed(1)} m/s)
                </span>
              </span>
            </div>
            <div className="flex justify-between py-1.5">
              <span className="text-slate-500">Track / Heading</span>
              <span className="font-mono text-slate-900">
                {trackDeg.toFixed(1)}° ({cardinal})
              </span>
            </div>
            <div className="flex justify-between py-1.5">
              <span className="text-slate-500">Position</span>
              <span className="font-mono text-slate-900">
                {flight.latitude.toFixed(3)}°, {flight.longitude.toFixed(3)}°
              </span>
            </div>
          </div>
        </div>

        {/* Section 2: Signal & Transponder */}
        <div>
          <div className="mb-1.5 flex items-center gap-1.5 border-b border-slate-200 pb-1 text-[10px] font-semibold uppercase tracking-wider text-blue-900">
            <Radio className="h-3.5 w-3.5" />
            <span>Signal &amp; Transponder</span>
          </div>
          <div className="divide-y divide-slate-100 tabular-nums">
            <div className="flex justify-between py-1.5">
              <span className="text-slate-500">Source</span>
              <span className="font-mono font-medium text-slate-900">
                {flight.telemetry_source || "ADS-B"}
              </span>
            </div>
            <div className="flex justify-between py-1.5">
              <span className="text-slate-500">Squawk</span>
              <span
                className={`font-mono font-semibold ${
                  flight.squawk && ["7500", "7600", "7700"].includes(flight.squawk)
                    ? "rounded bg-red-100 px-1.5 text-red-800"
                    : "text-slate-900"
                }`}
              >
                {flight.squawk || "N/A"}
              </span>
            </div>
            <div className="flex justify-between py-1.5">
              <span className="text-slate-500">Last Contact</span>
              <span className="font-mono text-slate-900">
                {flight.contact_age_s != null ? `${flight.contact_age_s}s ago` : "Live"}
              </span>
            </div>
          </div>
        </div>

        {/* Section 3: ML Phase & IsolationForest Diagnostics */}
        <div>
          <div className="mb-1.5 flex items-center gap-1.5 border-b border-slate-200 pb-1 text-[10px] font-semibold uppercase tracking-wider text-blue-900">
            <Gauge className="h-3.5 w-3.5" />
            <span>Unsupervised ML Assessment</span>
          </div>
          <div className="space-y-2 pt-1 tabular-nums">
            <div className="flex justify-between">
              <span className="text-slate-500">KMeans Phase</span>
              <span className="font-semibold text-slate-900">
                {flight.flight_phase}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Decision Score</span>
              <span
                className={`font-mono font-semibold ${
                  flight.is_anomaly ? "text-red-700" : "text-emerald-700"
                }`}
              >
                {flight.anomaly_score > 0 ? "+" : ""}
                {flight.anomaly_score.toFixed(4)}
              </span>
            </div>
            <div>
              <div className="mb-1 flex justify-between text-[10px] text-slate-400">
                <span>Anomalous (&lt; 0.00)</span>
                <span>Cutoff 0.00</span>
                <span>Nominal (&gt; 0.00)</span>
              </div>
              <div className="relative h-2 w-full overflow-hidden rounded-full bg-slate-200">
                <div className="absolute bottom-0 left-1/2 top-0 w-px bg-slate-500 z-10" />
                <div
                  style={{ width: `${scorePct}%` }}
                  className={`h-full transition-all ${
                    flight.is_anomaly ? "bg-red-600" : "bg-blue-900"
                  }`}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
}
