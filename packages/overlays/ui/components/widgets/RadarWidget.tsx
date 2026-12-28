import { useEffect, useMemo, useState } from "react";
import { RADAR_RING_RADII_M, beepZonePath, projectRadar, type RadarDrawableCar, type RadarTone } from "../../lib/overlay-widgets/radar";
import type { WidgetStatus } from "../../lib/overlay-widgets/timing-common";
import { useWidgetFeed } from "../../lib/overlay-widgets/timing-feed";
import { useOverlayEditing, useOverlaySample } from "../../lib/overlay-widgets/sample";
import { BEEP_NEAR_M, DEFAULT_RADAR_SENSITIVITY, RADAR_MAX_RANGE_M } from "@raceiq/shared/telemetry/live/radar";
import { TimingWidgetFrame } from "./TimingWidgetFrame";
import type { LiveRiskLevel } from "@raceiq/shared/telemetry/live/gap-trend";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";

const HIDE_DELAY_MS = 2_000;

const RISK_RING: Partial<Record<LiveRiskLevel, string>> = {
  low: "var(--risk-low)",
  medium: "var(--risk-medium)",
  high: "var(--risk-high)",
};

const TONE_FILL: Record<RadarTone, string> = {
  player: "var(--app-accent)",
  neutral: "var(--app-text-muted)",
  caution: "var(--severity-caution)",
  critical: "var(--severity-critical)",
};

function CarSprite({ car, lengthM, widthM }: { car: Pick<RadarDrawableCar, "x" | "y" | "rotationDeg" | "tone"> & { risk?: LiveRiskLevel | null }; lengthM: number; widthM: number }) {
  const halfL = lengthM / 2;
  const halfW = widthM / 2;
  const wheelW = widthM * 0.22;
  const wheelL = lengthM * 0.2;
  const wheelX = halfW - wheelW * 0.3;
  const wheelY = lengthM * 0.28;
  const noseY = -halfL;
  const shoulderY = -halfL * 0.55;
  const body = [
    `M ${-halfW * 0.55} ${noseY + lengthM * 0.04}`,
    `Q 0 ${noseY - lengthM * 0.04} ${halfW * 0.55} ${noseY + lengthM * 0.04}`,
    `L ${halfW} ${shoulderY}`,
    `L ${halfW} ${halfL - lengthM * 0.12}`,
    `Q ${halfW} ${halfL} ${halfW * 0.7} ${halfL}`,
    `L ${-halfW * 0.7} ${halfL}`,
    `Q ${-halfW} ${halfL} ${-halfW} ${halfL - lengthM * 0.12}`,
    `L ${-halfW} ${shoulderY}`,
    "Z",
  ].join(" ");
  const cockpit = [
    `M ${-halfW * 0.6} ${-lengthM * 0.12}`,
    `L ${-halfW * 0.45} ${-lengthM * 0.26}`,
    `L ${halfW * 0.45} ${-lengthM * 0.26}`,
    `L ${halfW * 0.6} ${-lengthM * 0.12}`,
    `L ${halfW * 0.55} ${lengthM * 0.2}`,
    `L ${-halfW * 0.55} ${lengthM * 0.2}`,
    "Z",
  ].join(" ");
  const ringColor = car.risk ? RISK_RING[car.risk] : undefined;
  return (
    <g transform={`translate(${car.x} ${car.y}) rotate(${car.rotationDeg})`}>
      {[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sy]) => (
        <rect key={`${sx}${sy}`} x={sx * wheelX - wheelW / 2} y={sy * wheelY - wheelL / 2} width={wheelW} height={wheelL} rx={wheelW * 0.25} fill="var(--radar-car-wheel)" />
      ))}
      <path d={body} fill={TONE_FILL[car.tone]} stroke="var(--radar-car-outline)" strokeWidth={0.12} strokeLinejoin="round" />
      <path d={cockpit} fill="var(--radar-car-cockpit)" />
      {ringColor && <ellipse data-testid="radar-risk-ring" data-risk={car.risk} rx={halfW + widthM * 0.25} ry={halfL + lengthM * 0.12} fill="none" stroke={ringColor} strokeWidth={0.25} />}
    </g>
  );
}

function SideBars({ count, side, label }: { count: number; side: "left" | "right"; label: string }) {
  if (count === 0) return null;
  const bars = Array.from({ length: count }, (_, index) => index);
  return (
    <div role="img" aria-label={label} className={`absolute top-1/4 bottom-1/4 flex gap-1 ${side === "left" ? "left-1 flex-row" : "right-1 flex-row-reverse"}`}>
      {bars.map((bar) => (
        <span key={bar} className="w-1.5 rounded-full" style={{ background: "var(--severity-critical)" }} />
      ))}
    </div>
  );
}

export function RadarWidget({ unit }: { unit: "metric" | "imperial" }) {
  const feed = useWidgetFeed(unit);
  const editing = useOverlayEditing();
  const sample = useOverlaySample();
  const { displaySettings } = useSettings();
  const showBeepZones = editing || sample !== null;
  const sampleSensitivity = sample === null ? undefined : displaySettings.radioProximityRadarSensitivity ?? DEFAULT_RADAR_SENSITIVITY;
  const projection = useMemo(() => {
    const projected = projectRadar(feed.frame);
    if (sampleSensitivity === undefined || projected.state !== "live") return projected;
    const scale = sampleSensitivity / DEFAULT_RADAR_SENSITIVITY;
    return { ...projected, rangeM: projected.rangeM * scale, beepFarM: projected.beepFarM * scale };
  }, [feed.frame, sampleSensitivity]);
  const rangeRings = projection.state === "live" ? [...RADAR_RING_RADII_M.filter((radius) => radius < projection.rangeM), projection.rangeM] : [];
  const status: WidgetStatus = feed.status !== "live" ? feed.status : projection.state;
  const occupied = status === "live" && projection.state === "live" && (projection.cars.length > 0 || projection.left > 0 || projection.right > 0);
  const [visible, setVisible] = useState(occupied);
  useEffect(() => {
    if (occupied) {
      setVisible(true);
      return;
    }
    // Hold briefly after the last car leaves so a car hovering at the edge of range does not make it flicker.
    const timer = setTimeout(() => setVisible(false), HIDE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [occupied]);
  if (!showBeepZones && !occupied && !(visible && status === "live")) return null;
  return (
    <TimingWidgetFrame status={status}>
      {projection.state === "live" && (
        <div className="relative h-full w-full">
          <svg
            className="h-full w-full"
            viewBox={`${-RADAR_MAX_RANGE_M} ${-RADAR_MAX_RANGE_M} ${RADAR_MAX_RANGE_M * 2} ${RADAR_MAX_RANGE_M * 2}`}
            preserveAspectRatio="xMidYMid meet"
            aria-hidden="true"
          >
            {rangeRings.map((radius) => {
              const boundary = radius === projection.rangeM;
              return (
                <circle key={radius} r={radius} fill="none" stroke="currentColor" strokeOpacity={boundary ? 0.32 : 0.18} strokeWidth={0.1} data-testid={boundary ? "radar-range-ring" : undefined} />
              );
            })}
            {showBeepZones && projection.source === "positions" && (
              <g fill="none" strokeWidth={0.12} strokeDasharray="0.5 0.35">
                <path d={beepZonePath(projection.beepFarM, projection.lengthM, projection.widthM)} stroke={TONE_FILL.caution} />
                <path d={beepZonePath(BEEP_NEAR_M, projection.lengthM, projection.widthM)} stroke={TONE_FILL.critical} />
              </g>
            )}
            {projection.cars.map((car) => (
              <CarSprite key={car.id} car={car} lengthM={projection.lengthM} widthM={projection.widthM} />
            ))}
            <CarSprite car={{ x: 0, y: 0, rotationDeg: 0, tone: "player" }} lengthM={projection.lengthM} widthM={projection.widthM} />
          </svg>
          <SideBars count={projection.left} side="left" label={m.overlays_radar_car_left()} />
          <SideBars count={projection.right} side="right" label={m.overlays_radar_car_right()} />
        </div>
      )}
    </TimingWidgetFrame>
  );
}
