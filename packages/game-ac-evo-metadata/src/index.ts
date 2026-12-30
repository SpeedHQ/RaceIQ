import type { GameAdapter } from "@raceiq/shared/games/types";

export const acEvoAdapter: GameAdapter = {
  id: "ac-evo",
  displayName: "Assetto Corsa Evo",
  shortName: "AC Evo",
  routePrefix: "ac-evo",
  telemetry: {
    fuel: { packetUnit: "litre", binding: { kind: "value", semanticId: "fuel.fuel" } },
    tireTemperature: { packetUnit: "celsius", binding: { kind: "value", semanticId: "tire.temperature.surface.representative" } },
    tireCarcassTemperature: { packetUnit: "celsius", binding: { kind: "value", semanticId: "tire.temperature.core" } },
    brakeTemperature: { packetUnit: "celsius", binding: { kind: "value", semanticId: "brakes.brake-temp" } },
    tirePressure: { packetUnit: "psi", binding: { kind: "value", semanticId: "tires.tire-pressure" } },
    weather: { source: "direct", freshness: "continuous", binding: { kind: "group", required: ["weather.air-temp"] } },
    pitStatus: { source: "direct", freshness: "continuous", binding: { kind: "value", semanticId: "race.pit-status" } },
    analysis: {
      balance: {
        source: "derived",
        confidence: "high",
        binding: { kind: "derived", derivation: "physical-balance-v1", requires: ["motion.speed", "motion.acceleration-x", "motion.angular-velocity-y", "tires.tire-slip-angle"] },
      },
      brakeBias: { source: "direct", freshness: "continuous", binding: { kind: "value", semanticId: "brakes.brake-bias" } },
      gForce: { source: "derived", confidence: "exact", binding: { kind: "derived", derivation: "g-force-v1", requires: ["motion.acceleration-x", "motion.acceleration-z"] } },
      gripDemand: {
        source: "derived",
        confidence: "high",
        display: "per-wheel",
        binding: { kind: "derived", derivation: "friction-circle-v1", requires: ["motion.speed", "tires.wheel-rotation-speed", "tires.tire-slip-angle"] },
      },
      traction: {
        source: "derived",
        confidence: "exact",
        display: "per-wheel",
        binding: { kind: "derived", derivation: "traction-v1", requires: ["motion.speed", "inputs.steer", "tires.wheel-rotation-speed"] },
      },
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
      suspensionCompressionBias: {
        source: "derived",
        confidence: "exact",
        display: "compression-bias",
        binding: { kind: "derived", derivation: "compression-bias-v1", requires: ["suspension.norm-suspension-travel"] },
      },
    },
  },
  coordSystem: "ac-evo",
  nativeSectors: false,
  appendsDelayedFinishFrame: true,
  authoritativeTrackLength: false,
  steeringCenter: 0,
  // Steer is emitted as steerAngle(-1..1) × 127 by the parser (Forza ±127
  // convention), so the usable range is 127 — not 1. Corner detection scales
  // its steering thresholds by this; a value of 1 breaks detection entirely.
  steeringRange: 127,
  tireHealthThresholds: { green: 0.85, yellow: 0.7 },
  tireTempThresholds: { cold: 70, warm: 100, hot: 120 },
  // AC Evo tyre type (road/semi-slick/slick) is not exposed per packet, so the
  // default assumes the slick/GT window from the game's thermal reference
  // (slick 75-100, semi 60-85, road 40-70 °C core).
  tireTempOptimal: {
    default: { min: 75, max: 100 },
    compounds: { dry_compound: { min: 75, max: 100 }, wet_compound: { min: 50, max: 70 } },
  },
  suspensionThresholds: { values: [25, 65, 85], millimeterMode: "centered", calibrateFromIdle: true },
  suspensionTravelRangeMm: { min: 0, max: 50 },
  brakeTempThresholds: {
    front: { warm: 650, hot: 700 },
    rear: { warm: 450, hot: 500 },
  },

  getCarName(identity: string): string {
    return identity;
  },

  getTrackName(identity: string): string {
    return identity;
  },

  getSharedTrackName(_identity: string): string | undefined {
    return undefined;
  },

  carForwardOffset(yaw) {
    return [Math.sin(yaw), Math.cos(yaw)];
  },
  followViewRotation(yaw) {
    return Math.PI - yaw;
  },
};
