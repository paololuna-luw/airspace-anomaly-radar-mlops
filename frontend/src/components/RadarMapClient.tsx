"use client";

import dynamic from "next/dynamic";
import { FlightTelemetry, RadarScope } from "@/types/radar";
import type { MapDisplayMode, MapJumpCommand } from "./RadarMap";

const RadarMapDynamic = dynamic(() => import("./RadarMap"), {
  ssr: false,
  loading: () => (
    <div className="flex h-[650px] min-h-[650px] w-full items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-sm text-slate-600">
      <div className="flex items-center gap-2.5">
        <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-blue-900" />
        <span>Loading Airspace Cartography...</span>
      </div>
    </div>
  ),
});

interface RadarMapClientProps {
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

export default function RadarMapClient(props: RadarMapClientProps) {
  return <RadarMapDynamic {...props} />;
}
