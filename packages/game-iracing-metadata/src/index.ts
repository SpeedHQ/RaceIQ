import type { GameAdapter } from "@raceiq/shared/games/types";

const carNames = new Map<string, string>();
const trackNames = new Map<string, string>();

/**
 * iRacing publishes car and track identity in its session-info block instead
 * of a client-side bundled catalogue. This setter is for accepted live-source
 * metadata; parsers and replay/import paths must remain side-effect free.
 */
export function rememberIRacingIdentity(identity: {
  carId: number;
  carName: string;
  trackId: number;
  trackName: string;
}): void {
  if (identity.carId >= 0 && identity.carName) {
    carNames.set(String(identity.carId), identity.carName);
  }
  if (identity.trackId >= 0 && identity.trackName) {
    trackNames.set(String(identity.trackId), identity.trackName);
  }
}

export function injectDiscoveredIRacingIdentity(
  cars: Iterable<{ carId: string; name: string }>,
  tracks: Iterable<{ trackId: string; name: string }>,
): void {
  for (const car of cars) {
    carNames.set(car.carId, car.name);
  }
  for (const track of tracks) {
    trackNames.set(track.trackId, track.name);
  }
}

export const iracingAdapter: GameAdapter = {
  id: "iracing",
  displayName: "iRacing",
  shortName: "iRacing",
  routePrefix: "iracing",
  telemetry: {
    fuel: { packetUnit: "litre", binding: { kind: "value", semanticId: "fuel.fuel" } },
    // Unit metadata is retained; pit snapshots are not live temperature channels.
    tireTemperature: { packetUnit: "celsius" },
    clutch: { source: "direct", freshness: "continuous", binding: { kind: "value", semanticId: "inputs.clutch" } },
    pitStatus: { source: "direct", freshness: "continuous", binding: { kind: "value", semanticId: "race.on-pit-road" } },
    analysis: {
      balance: { source: "derived", confidence: "high", binding: { kind: "derived", derivation: "physical-balance-v1", requires: ["motion.speed", "motion.acceleration-x", "motion.angular-velocity-y"] } },
      gForce: { source: "derived", confidence: "exact", binding: { kind: "derived", derivation: "g-force-v1", requires: ["motion.acceleration-x", "motion.acceleration-z"] } },
      gripDemand: { source: "unavailable", reason: "source-limitation" },
      tireTemperature: { source: "unavailable", reason: "source-limitation" },
      surface: { source: "direct", freshness: "continuous", display: "vehicle", binding: { kind: "value", semanticId: "identity.player-track-surface" } },
      slipRatio: { source: "unavailable", reason: "source-limitation" },
      slipAngle: { source: "unavailable", reason: "source-limitation" },
      lateralSlip: { source: "unavailable", reason: "source-limitation" },
      wheelRotation: { source: "unavailable", reason: "source-limitation" },
      tireHealth: { source: "direct", freshness: "pit-snapshot", display: "per-wheel", binding: { kind: "value", semanticId: "tires.tire-wear" } },
      tireWearRate: { source: "unavailable", reason: "source-limitation" },
      tirePressure: { source: "unavailable", reason: "source-limitation" },
      suspensionTravel: { source: "direct", freshness: "continuous", display: "millimeters", binding: { kind: "value", semanticId: "suspension.suspension-travel-m" } },
      suspensionCompressionBias: { source: "unavailable", reason: "source-limitation" },
    },
  },
  // iRacing's public telemetry exposes lap distance directly. It does not
  // provide a stable world-space racing-line position in the live SDK row.
  coordSystem: "lap-distance",
  sceneFlipX: false,
  // SplitTimeInfo splits vary per track (2–6) and match neither real-world nor
  // other games' sectors; laps use RaceIQ's three sectors and keep these as native splits.
  nativeSectors: false,
  getNativeSectorLayout(packet) {
    const starts = packet.iracing?.sectorStarts;
    if (!starts?.length) return undefined;
    return {
      starts,
      lapFraction: packet.iracing?.lapDistancePct,
      trackLengthM: packet.iracing?.trackLengthM,
    };
  },
  appendsDelayedFinishFrame: false,
  authoritativeTrackLength: true,
  steeringCenter: 0,
  steeringRange: 127,
  tireHealthThresholds: { green: 0.85, yellow: 0.70 },
  tireTempThresholds: { cold: 70, warm: 100, hot: 120 },
  suspensionThresholds: { values: [25, 65, 85] },
  suspensionTravelRangeMm: { min: 0, max: 100 },
  tirePressureOptimal: { min: 24, max: 32 },

  getCarName(carId: string): string {
    return carNames.get(carId) ?? `iRacing car #${carId}`;
  },

  getTrackName(trackId: string): string {
    return trackNames.get(trackId) ?? `iRacing track #${trackId}`;
  },

  carForwardOffset(yaw) {
    return [Math.sin(yaw), Math.cos(yaw)];
  },

  followViewRotation(yaw) {
    return Math.PI - yaw;
  },
};
