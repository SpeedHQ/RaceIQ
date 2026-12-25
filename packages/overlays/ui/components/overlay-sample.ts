import type { InputMarkerReferenceState, LiveInputMarkers } from "@raceiq/shared/racing/live/input-markers";
import type { LiveSegmentTiming } from "@raceiq/shared/racing/live/types";
import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { buildLiveTelemetryView, type LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import type { LiveRiskyCar } from "@raceiq/shared/telemetry/live/gap-trend";
import { BEEP_FULL_RANGE_SPEED_MPS, beepFarM, radarRangeM, type LiveRadarData } from "@raceiq/shared/telemetry/live/radar";
import type { OverlaySampleTelemetry } from "../lib/overlay-widgets/sample";
import type { OverlayConfig } from "../lib/streaming-config";
import { KPA_PER_PSI, type OverlayData, type OverlayPressure } from "../lib/streaming-data";
import { overlaySampleData } from "../host";
import type { RecapSample } from "./widgets/RecapWidget";

export interface LiveFixture {
  schema: LiveTelemetrySchemaMessageV1;
  frame: LiveTelemetryFrameMessageV1;
  view: LiveTelemetryView;
}

interface Channel {
  id: string;
  unit: string | null;
  value: unknown;
}

/** Appends native channels the overlay widgets read on top of a dashboard fixture. */
function withChannels(base: LiveFixture, suffix: string, channels: readonly Channel[], context: LiveTelemetryFrameMessageV1["context"]): LiveFixture {
  const schema: LiveTelemetrySchemaMessageV1 = {
    ...base.schema,
    schemaId: `${base.schema.schemaId}-${suffix}`,
    definitions: [
      ...base.schema.definitions,
      ...channels.map(({ id, unit }) => ({ semanticId: id, unit, mappingStatus: "direct" as const, schemaVersion: "1", limitations: [] })),
    ],
  };
  const frame: LiveTelemetryFrameMessageV1 = {
    ...base.frame,
    schemaId: schema.schemaId,
    values: [...base.frame.values, ...channels.map(({ value }) => value)] as never[],
    context,
  };
  return { schema, frame, view: buildLiveTelemetryView(schema, frame)! };
}

const SAMPLE_MARKER_REFERENCE: InputMarkerReferenceState = {
  lapTimeS: 92.184,
  nextBrake: { distanceToM: 142, marker: { lapDistanceM: 1840, entrySpeedMps: 82.4, peakBrake: 0.94, minSpeedMps: 31.2 } },
  nextThrottle: { distanceToM: 96, marker: { lapDistanceM: 1930, pickupSpeedMps: 33.6, minSpeedMps: 31.2 } },
  lastBrake: { deltaM: 8 },
  lastThrottle: { deltaM: -5 },
  lastSegment: null,
};

const SAMPLE_RACING_LINE_REFERENCE: InputMarkerReferenceState = {
  ...SAMPLE_MARKER_REFERENCE,
  lastSegment: {
    cornerIndex: 1,
    segmentKey: null,
    label: "Paddock Hill",
    timeS: 4.21,
    deltaTimeS: -0.12,
    brakeDeltaM: 6,
    brakeDistanceM: 58,
    deltaBrakeDistanceM: 4,
  },
};

const SAMPLE_INPUT_MARKERS: LiveInputMarkers = {
  available: true,
  references: { last: SAMPLE_MARKER_REFERENCE, "session-best": SAMPLE_MARKER_REFERENCE, "all-time-best": SAMPLE_MARKER_REFERENCE, "racing-line": SAMPLE_RACING_LINE_REFERENCE, "next-step": null, "fastest-local": null, pinned: null },
};

const SAMPLE_SEGMENTS: LiveSegmentTiming = {
  status: "live",
  lapNumber: 4,
  activeIndex: 3,
  referenceLapS: 92.184,
  segments: [
    { key: "0", name: "Paddock Hill Bend", type: "corner", number: 1, state: "done", timeS: 4.31, referenceS: 4.2, deltaS: 0.11, lastTimeS: 4.31, lastDeltaS: 0.11 },
    { key: "1", name: "Druids", type: "corner", number: 2, state: "done", timeS: 3.42, referenceS: 3.51, deltaS: -0.09, lastTimeS: 3.42, lastDeltaS: -0.09 },
    { key: "2", name: "Graham Hill Bend", type: "corner", number: 3, state: "done", timeS: 5.02, referenceS: 5.02, deltaS: 0, lastTimeS: 5.02, lastDeltaS: 0 },
    { key: "3", name: "Surtees", type: "corner", number: 4, state: "active", timeS: 1.74, referenceS: 3.9, deltaS: -0.04, lastTimeS: 3.88, lastDeltaS: -0.02 },
    { key: "4", name: "Back straight", type: "straight", state: "upcoming", timeS: null, referenceS: 8.4, deltaS: null, lastTimeS: 8.52, lastDeltaS: 0.12 },
    { key: "5", name: "", type: "corner", number: 5, state: "upcoming", timeS: null, referenceS: 4.76, deltaS: null, lastTimeS: 4.7, lastDeltaS: -0.06 },
  ],
};

// F1 25 publishes competitor gaps, session clock, FIA flags and safety-car state natively.
const SAMPLE_RADAR: LiveRadarData = {
  version: 1,
  source: "positions",
  state: "live",
  rangeM: radarRangeM(),
  player: { lengthM: 4.6, widthM: 1.9 },
  beepFarM: beepFarM(BEEP_FULL_RANGE_SPEED_MPS),
  cars: [
    { id: "1", forwardM: 0.8, rightM: -3.2, headingRad: 0.05, alongside: "near" },
    { id: "2", forwardM: 11, rightM: 1.5, headingRad: -0.08, alongside: "none" },
    { id: "3", forwardM: -14, rightM: -0.6, headingRad: 0.02, alongside: "none" },
  ],
  left: 1,
  right: 0,
};

const SAMPLE_RISKY_CARS: readonly LiveRiskyCar[] = [
  { carId: "1", level: "high", incidentCount: 3, trackCutCount: 0, driverName: "B. Racer", carNumber: "7" },
  { carId: "2", level: "medium", incidentCount: 1, trackCutCount: 1, driverName: "C. Player", carNumber: "12" },
  { carId: "3", level: "low", incidentCount: 0, trackCutCount: 1, driverName: "D. Pace", carNumber: "21" },
];

// F1 25 reports fuel as a fraction of the tank.
const SAMPLE_PIT_FUEL = { fuelPerLap: 0.022, currentLapFuelUsed: 0.011, fuelToFinish: 0.308 };

let f1OverlayFixture: LiveFixture | undefined;

/** Built on first use: the dashboard fixtures it extends come from the host. */
export function getF1OverlayFixture(): LiveFixture {
  if (f1OverlayFixture) return f1OverlayFixture;
  const { fakeF1SemanticFixture, fakeGapTrend, fakePit, fakeSectors } = overlaySampleData();
  f1OverlayFixture = withChannels(
  fakeF1SemanticFixture,
  "overlays",
  [
    { id: "race.competitor.position", unit: null, value: [1, 2, 3, 4, 5] },
    { id: "timing.competitor.gap-to-ahead", unit: "s", value: [0, 1.204, 0.842, 1.517, 2.031] },
    { id: "race.competitor.driver-name", unit: null, value: ["A. Driver", "B. Racer", "C. Player", "D. Pace", "E. Apex"] },
    { id: "session.session-type", unit: null, value: "race" },
    { id: "timing.session-time-left-ms", unit: "ms", value: 1_234_000 },
    { id: "timing.total-laps", unit: null, value: 12 },
    { id: "diagnostics.vehicle-fia-flags", unit: null, value: 3 },
    { id: "race.safety-car-status", unit: null, value: 2 },
  ],
  { sectors: fakeSectors, pit: { ...fakePit, ...SAMPLE_PIT_FUEL }, inputMarkers: SAMPLE_INPUT_MARKERS, segments: SAMPLE_SEGMENTS, radar: SAMPLE_RADAR, gapTrend: { ...fakeGapTrend, riskTracked: true, riskyCars: SAMPLE_RISKY_CARS } },
);
  return f1OverlayFixture;
}

let sampleOverlayTelemetry: OverlaySampleTelemetry | undefined;

export function getSampleOverlayTelemetry(): OverlaySampleTelemetry {
  sampleOverlayTelemetry ??= { ...getF1OverlayFixture(), sessionLaps: overlaySampleData().fakeSessionLaps };
  return sampleOverlayTelemetry;
}

const SAMPLE_STANDINGS: OverlayData["standings"] = [
  { sourceIndex: 0, position: 1, name: "A. Driver", gapToLeaderS: 0, isPlayer: false },
  { sourceIndex: 1, position: 2, name: "B. Racer", gapToLeaderS: 1.284, isPlayer: false },
  { sourceIndex: 2, position: 3, name: "You", gapToLeaderS: 2.617, isPlayer: true },
  { sourceIndex: 3, position: 4, name: "D. Speed", gapToLeaderS: 4.103, isPlayer: false },
  { sourceIndex: 4, position: 5, name: "E. Apex", gapToLeaderS: 5.776, isPlayer: false },
];

const SAMPLE_RECAP_LAP_TIMES = [98.742, 97.315, 96.904, 96.488, 101.902, 96.231, 96.105, 95.977, 96.312, 95.844, 96.02, 96.158];

export const SAMPLE_RECAP: RecapSample = {
  session: { finishingPosition: 3 },
  recap: {
    sessionId: 0,
    gameId: "fm-2023",
    carName: "2023 Cadillac V-Series.R",
    trackName: "Hakone Club",
    carId: "sample",
    trackId: "sample",
    createdAt: "2026-01-01T00:00:00.000Z",
    lapsValid: 11,
    lapsTotal: 12,
    bestLapSec: 95.844,
    bestLapId: 10,
    timeOnTrackSec: 1062.096,
    distanceM: 11_880,
    sparkline: SAMPLE_RECAP_LAP_TIMES.map((lapTimeSec, index) => ({ lapId: index + 1, lapNumber: index + 1, lapTimeSec, isValid: index !== 4 })),
    theoretical: { bestSectorTimes: [31.781, 32.044, 31.812], sumSec: 95.637, deltaToBestSec: 0.207 },
    sectorStarts: [0, 1 / 3, 2 / 3],
    improvementSec: 2.898,
    consistency: { stdDevSec: 0.642, rating: 4 },
    personalBest: { isNew: true, previousBestSec: 96.201 },
    sectors: [
      { index: 1, bestLapSec: 31.9, sessionBestSec: 31.781, allTimeBestSec: 31.84, status: "record" },
      { index: 2, bestLapSec: 32.044, sessionBestSec: 32.044, allTimeBestSec: 31.98, status: "session-best" },
      { index: 3, bestLapSec: 31.9, sessionBestSec: 31.812, allTimeBestSec: 31.75, status: "lost" },
    ],
  },
};

export function sampleOverlayData(unit: OverlayConfig["unit"]): OverlayData {
  const samplePressure = (psi: number): OverlayPressure => unit === "metric" ? { value: Math.round(psi * KPA_PER_PSI), unit: "kPa" } : { value: psi, unit: "psi" };
  return {
    status: "live",
    speed: unit === "metric" ? 234 : 145,
    speedUnit: unit === "metric" ? "km/h" : "mph",
    gear: "4",
    rpm: 8420,
    rpmFraction: 0.84,
    throttlePct: 82,
    brakePct: 0,
    steerPct: -18,
    clutchPct: 15,
    lapNumber: 8,
    totalLaps: 20,
    currentLapS: 74.326,
    lastLapS: 92.611,
    bestLapS: 92.184,
    estimatedLapS: 91.966,
    racePosition: 3,
    deltaToBestS: -0.218,
    distanceDrivenM: 48_612,
    standings: SAMPLE_STANDINGS,
    nearby: SAMPLE_STANDINGS.slice(1, 4),
    raceDataStatus: "available",
    damage: { variant: "closed-wheel", front: 109.7, rear: 49, left: 0, right: 12.9, centre: 171.7 },
    damageDataStatus: "available",
    sectorsDataStatus: "available",
    tiresDataStatus: "available",
    fuelDataStatus: "available",
    sectors: { count: 3, current: 2, currentTimes: [30.112, 31.004, undefined], lastTimes: [30.288, 31.102, 31.221], bestTimes: [30.112, 30.951, 31.034], lastLapS: 92.611, bestLapS: 92.184 },
    tires: {
      compound: "Soft",
      thresholdsC: { cold: 70, warm: 100, hot: 120 },
      wheels: {
        fl: { tempC: 92, healthPct: 88, pressure: samplePressure(27.6), brakeTempC: 512 },
        fr: { tempC: 104, healthPct: 81, pressure: samplePressure(27.9), brakeTempC: 548 },
        rl: { tempC: 86, healthPct: 93, pressure: samplePressure(27.1), brakeTempC: 401 },
        rr: { tempC: 95, healthPct: 90, pressure: samplePressure(27.3), brakeTempC: 433 },
      },
    },
    fuel: { amount: 42.6, unit: "L", capacityL: 109.2, fillRatio: 0.39, perLap: 2.41, lapsRemaining: 17.7, pitInLaps: 9.5, limitedBy: "tires" },
    gLat: 1.84,
    gLon: -0.42,
    weather: { airTempC: 24.5, trackTempC: 36.2, rainPct: 10, f1Kind: 1 },
    electronics: { tcLevel: 4, tcCut: 2, absLevel: 3, tcActive: true, absActive: false, drsActive: false, drsAvailable: true, batteryPct: 72 },
    ers: { format2026: false, storePct: 64, storeJ: 2_560_000, mode: "hotlap", deployedJ: 1_180_000, harvestedJ: 940_000, drsActive: false, drsAvailable: true },
  };
}
