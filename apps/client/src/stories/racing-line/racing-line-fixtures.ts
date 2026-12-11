import type { GripEnvelope, LapRacingLineComparison, PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";

const bins = Array.from({ length: 12 }, (_, i) => {
  const speed = 10 + i * 6;
  const saturated = i % 4 !== 3;
  return {
    speed,
    samples: 40 - i,
    lateral: (14 + i * 0.6) * (saturated ? 1 : 0.8),
    lateralSource: saturated ? ("saturated" as const) : ("demonstrated" as const),
    braking: 11 + i * 0.4,
    brakingSource: i < 8 ? ("saturated" as const) : ("demonstrated" as const),
    drive: Math.max(1.5, 6 - i * 0.4),
  };
});

export const fullEnvelope: GripEnvelope = { binWidth: 6, bins, topSpeed: 82 };

export const readyLine: PersonalRacingLine = {
  status: "ready",
  line: { points: [[0, 0], [10, 0]], distance: [0, 10], speed: [40, 42], phase: ["full", "brake"], length: 3900 },
  corners: [
    { index: 1, segmentKey: "t1", brakeAt: 120, apexAt: 250, fullThrottleAt: 330, entrySpeed: 62, apexSpeed: 28, apexLateral: 16.1, entryBraking: 15.5 },
    { index: 2, segmentKey: null, brakeAt: 900, apexAt: 980, fullThrottleAt: 1040, entrySpeed: 55, apexSpeed: 31, apexLateral: 16.4, entryBraking: 14.9 },
    { index: 3, segmentKey: "t10-11", brakeAt: 2400, apexAt: 2500, fullThrottleAt: 2620, entrySpeed: 70, apexSpeed: 36, apexLateral: 17.0, entryBraking: 15.6 },
    { index: 4, segmentKey: null, brakeAt: 3100, apexAt: 3150, fullThrottleAt: 3200, entrySpeed: 50, apexSpeed: 30, apexLateral: 16.3, entryBraking: 14.4 },
  ],
  envelope: fullEnvelope,
  generator: {
    limits: bins.map((bin) => ({ speed: bin.speed, lateral: 14 + (bin.speed - 10) * 0.1, braking: bin.braking, drive: bin.drive })),
    margin: 1.2,
    spacing: 3,
    frames: { used: 18_240, offTrack: 312 },
  },
  predictedLapTime: 87.07,
  basis: { lapIds: [1, 2], lapSetHash: "fixture", algorithmVersion: 1, computedAt: "2026-01-01T00:00:00.000Z" },
};

export const readyLap: LapRacingLineComparison = {
  status: "ready",
  basisLapSetHash: "fixture",
  offset: { median: 1.2, p95: 3.4 },
  distance: [0, 10],
  corners: [
    { index: 1, brakeAt: 140, apexSpeed: 26, fullThrottleAt: 350, brakeDelta: 20, apexSpeedDelta: -2, fullThrottleDelta: 20, timeDelta: 0.19, wheelsOut: 0 },
    { index: 2, brakeAt: null, apexSpeed: 32, fullThrottleAt: null, brakeDelta: null, apexSpeedDelta: 1, fullThrottleDelta: null, timeDelta: null, wheelsOut: 2 },
    { index: 3, brakeAt: 2380, apexSpeed: 37, fullThrottleAt: 2600, brakeDelta: -20, apexSpeedDelta: 1, fullThrottleDelta: -20, timeDelta: -0.04, wheelsOut: 1 },
    { index: 4, brakeAt: 3100, apexSpeed: null, fullThrottleAt: 3200, brakeDelta: 0, apexSpeedDelta: null, fullThrottleDelta: 0, timeDelta: 0.02, wheelsOut: 0 },
  ],
  excursions: [],
};

export const segmentLabel = (key: string): string | null => ({ t1: "T1 Paddock Hill Bend", "t10-11": "T10-11 Clearways" })[key] ?? null;

export const insufficientLine: PersonalRacingLine = { status: "insufficient-data", reason: "no-saturated-braking", envelope: { ...fullEnvelope, bins: bins.map((bin) => ({ ...bin, braking: 3, brakingSource: "demonstrated" as const })) } };
export const computingLine: PersonalRacingLine = { status: "computing", retryAfterMs: 1_000_000 };
export const unavailableLine: PersonalRacingLine = { status: "unavailable", reason: "unsupported-game" };
