import type { GameAdapter } from "@raceiq/shared/games/types";

export const f1Adapter: GameAdapter = {
  id: "f1-2025",
  displayName: "F1 2025",
  shortName: "F1 25",
  routePrefix: "f125",
  telemetry: {
    fuel: { packetUnit: "fraction", binding: { kind: "value", semanticId: "fuel.fuel" } },
    tireTemperature: { packetUnit: "celsius", binding: { kind: "value", semanticId: "tire.temperature.surface.representative" } },
    tireCarcassTemperature: { packetUnit: "celsius", binding: { kind: "value", semanticId: "tire.temperature.core" } },
    power: { packetUnit: "watt", binding: { kind: "value", semanticId: "engine.power" } },
    brakeTemperature: { packetUnit: "celsius", binding: { kind: "value", semanticId: "brakes.brake-temp" } },
    tirePressure: { packetUnit: "psi", binding: { kind: "value", semanticId: "tires.tire-pressure" } },
    ers: { source: "direct", freshness: "continuous", binding: { kind: "group", required: ["fuel.ers-store-energy"] } },
    clutch: { source: "direct", freshness: "continuous", binding: { kind: "value", semanticId: "inputs.clutch" } },
    weather: { source: "direct", freshness: "continuous", binding: { kind: "group", required: ["weather.air-temp"] } },
    analysis: {
      balance: { source: "derived", confidence: "high", binding: { kind: "derived", derivation: "physical-balance-v1", requires: ["motion.speed", "motion.acceleration-x", "motion.angular-velocity-y", "tires.tire-slip-angle"] } },
      brakeBias: { source: "direct", freshness: "continuous", binding: { kind: "value", semanticId: "brakes.brake-bias" } },
      gForce: { source: "derived", confidence: "exact", binding: { kind: "derived", derivation: "g-force-v1", requires: ["motion.acceleration-x", "motion.acceleration-z"] } },
      gripDemand: { source: "derived", confidence: "high", display: "per-wheel", binding: { kind: "derived", derivation: "friction-circle-v1", requires: ["motion.speed", "tires.wheel-rotation-speed", "tires.tire-slip-angle"] } },
      traction: { source: "derived", confidence: "exact", display: "per-wheel", binding: { kind: "derived", derivation: "traction-v1", requires: ["motion.speed", "inputs.steer", "tires.wheel-rotation-speed"] } },
      tireTemperature: { source: "direct", freshness: "continuous", display: "per-wheel", binding: { kind: "value", semanticId: "tire.temperature.surface.representative" } },
      surface: { source: "unavailable", reason: "source-limitation" },
      slipRatio: { source: "direct", freshness: "continuous", display: "per-wheel", binding: { kind: "value", semanticId: "tires.tire-slip-ratio" } },
      slipAngle: { source: "direct", freshness: "continuous", display: "per-wheel", binding: { kind: "value", semanticId: "tires.tire-slip-angle" } },
      lateralSlip: { source: "unavailable", reason: "source-limitation" },
      wheelRotation: { source: "direct", freshness: "continuous", display: "per-wheel", binding: { kind: "value", semanticId: "tires.wheel-rotation-speed" } },
      tireHealth: { source: "direct", freshness: "continuous", display: "per-wheel", binding: { kind: "value", semanticId: "tires.tire-wear" } },
      tireWearRate: { source: "derived", confidence: "high", display: "per-wheel", binding: { kind: "derived", derivation: "wear-rate-v1", requires: ["tires.tire-wear"] } },
      tirePressure: { source: "direct", freshness: "continuous", display: "per-wheel", binding: { kind: "value", semanticId: "tires.tire-pressure" } },
      suspensionTravel: { source: "direct", freshness: "continuous", display: "millimeters", binding: { kind: "value", semanticId: "suspension.suspension-travel-m" } },
      suspensionCompressionBias: { source: "unavailable", reason: "source-limitation" },
    },
  },
  coordSystem: "f1-2025",
 
  nativeSectors: false,
  getNativeSectorSplits(packet) {
    const f1 = packet.f1;
    if (!f1) return undefined;
    return [f1.sector1Time > 0 ? f1.sector1Time : undefined, f1.sector2Time > 0 ? f1.sector2Time : undefined];
  },
  appendsDelayedFinishFrame: true,
  authoritativeTrackLength: false,
  steeringCenter: 0,
  // Steer is emitted as steer(-1..1) × 127 by the parser (Forza ±127
  // convention), so the usable range is 127 — not 1. Corner detection scales
  // its steering thresholds by this; a value of 1 breaks detection entirely.
  steeringRange: 127,
  tireHealthThresholds: { green: 0.70, yellow: 0.50 },
  tireTempThresholds: { cold: 80, warm: 110, hot: 135 },
  // F1 25 exposes soft/medium/hard labels, not the underlying C1-C6 compound, so
  // dry windows use the published C-compound bands that each label typically maps
  // to (soft C4-C5, medium C3, hard C1-C2); inter/wet from the same table.
  tireTempOptimal: {
    default: { min: 75, max: 95 },
    compounds: {
      soft: { min: 75, max: 95 },
      medium: { min: 80, max: 105 },
      hard: { min: 85, max: 115 },
      inter: { min: 60, max: 80 },
      wet: { min: 50, max: 70 },
    },
  },
  suspensionThresholds: { values: [25, 65, 85] },
  suspensionTravelRangeMm: { min: 20, max: 80 },

  // Stubs — server adapter overrides with real lookups
  getCarName(carId: string): string {
    return `Car #${carId}`;
  },

  getTrackName(trackId: string): string {
    return `Track #${trackId}`;
  },

  getSharedTrackName(_trackId: string): string | undefined {
    return undefined;
  },

  carForwardOffset(yaw) { return [Math.sin(yaw), Math.cos(yaw)]; },
  followViewRotation(yaw) { return Math.PI - yaw; },
};
