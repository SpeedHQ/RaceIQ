import { getLMUCar, getLMUTrack, getLMUSharedTrackName, resolveLMUTrack } from "./catalog";
import type { GameAdapter } from "@raceiq/shared/games/types";

const carNames = new Map<string, string>();
const trackNames = new Map<string, string>();
const trackIds = new Map<string, string>();
const sharedTrackNames = new Map<string, string>();

export interface LMUIdentityRecord {
  carId: string;
  carName: string;
  carModel: string;
  trackId: string;
  trackName: string;
}

export function injectDiscoveredLMUIdentity(
  cars: Iterable<{ carId: string; name: string }>,
  tracks: Iterable<{ trackId: string; name: string }>,
): void {
  for (const car of cars) {
    carNames.set(car.carId, car.name);
  }
  for (const track of tracks) {
    trackNames.set(track.trackId, track.name);
    trackIds.set(track.name.trim().toLowerCase(), track.trackId);
    const sharedTrackName = getLMUSharedTrackName(track.name);
    if (sharedTrackName) sharedTrackNames.set(track.trackId, sharedTrackName);
  }
}

export const lmuAdapter: GameAdapter = {
  id: "lmu",
  displayName: "Le Mans Ultimate",
  shortName: "LMU",
  routePrefix: "lmu",
  telemetry: {
    fuel: {
      packetUnit: "litre",
      binding: { kind: "value", semanticId: "fuel.fuel" },
    },
    tireTemperature: {
      packetUnit: "celsius",
      binding: { kind: "value", semanticId: "tire.temperature.surface.representative" },
    },
    tireSurfaceProfile: {
      source: "direct",
      freshness: "continuous",
      binding: { kind: "group", required: ["tire.temperature.surface.inner", "tire.temperature.surface.middle", "tire.temperature.surface.outer"] },
    },
    power: {
      packetUnit: "watt",
      binding: { kind: "value", semanticId: "engine.power" },
    },
    torque: {
      packetUnit: "newton-metre",
      binding: { kind: "value", semanticId: "engine.torque" },
    },
    brakeTemperature: {
      packetUnit: "celsius",
      binding: { kind: "value", semanticId: "brakes.brake-temp" },
    },
    tirePressure: {
      packetUnit: "psi",
      binding: { kind: "value", semanticId: "tires.tire-pressure" },
    },
    clutch: {
      source: "direct",
      freshness: "continuous",
      binding: { kind: "value", semanticId: "inputs.clutch" },
    },
    weather: {
      source: "direct",
      freshness: "continuous",
      binding: {
        kind: "group",
        required: ["weather.air-temp", "weather.track-temp", "weather.rain-percent", "weather.weather-type"],
      },
    },
    pitStatus: {
      source: "direct",
      freshness: "continuous",
      binding: { kind: "value", semanticId: "race.on-pit-road" },
    },
    analysis: {
      balance: {
        source: "derived",
        confidence: "high",
        binding: {
          kind: "derived",
          derivation: "physical-balance-v1",
          requires: [
            "motion.speed",
            "motion.acceleration-x",
            "motion.angular-velocity-y",
            "tires.tire-slip-angle",
          ],
        },
      },
      gForce: {
        source: "derived",
        confidence: "exact",
        binding: {
          kind: "derived",
          derivation: "g-force-v1",
          requires: ["motion.acceleration-x", "motion.acceleration-z"],
        },
      },
      gripDemand: {
        source: "derived",
        confidence: "high",
        display: "per-wheel",
        binding: {
          kind: "derived",
          derivation: "friction-circle-v1",
          requires: [
            "motion.speed",
            "tires.wheel-rotation-speed",
            "tires.tire-slip-angle",
          ],
        },
      },
      traction: {
        source: "derived",
        confidence: "exact",
        display: "per-wheel",
        binding: {
          kind: "derived",
          derivation: "traction-v1",
          requires: [
            "motion.speed",
            "inputs.steer",
            "tires.wheel-rotation-speed",
          ],
        },
      },
      tireTemperature: {
        source: "direct",
        freshness: "continuous",
        display: "per-wheel",
        binding: { kind: "value", semanticId: "tire.temperature.surface.representative" },
      },
      surface: { source: "unavailable", reason: "source-limitation" },
      slipRatio: {
        source: "direct",
        freshness: "continuous",
        display: "per-wheel",
        binding: { kind: "value", semanticId: "tires.tire-slip-ratio" },
      },
      slipAngle: {
        source: "direct",
        freshness: "continuous",
        display: "per-wheel",
        binding: { kind: "value", semanticId: "tires.tire-slip-angle" },
      },
      lateralSlip: { source: "unavailable", reason: "source-limitation" },
      wheelRotation: {
        source: "direct",
        freshness: "continuous",
        display: "per-wheel",
        binding: { kind: "value", semanticId: "tires.wheel-rotation-speed" },
      },
      tireHealth: {
        source: "direct",
        freshness: "continuous",
        display: "per-wheel",
        binding: { kind: "value", semanticId: "tires.tire-wear" },
      },
      tireWearRate: {
        source: "derived",
        confidence: "high",
        display: "per-wheel",
        binding: {
          kind: "derived",
          derivation: "wear-rate-v1",
          requires: ["tires.tire-wear"],
        },
      },
      tirePressure: {
        source: "direct",
        freshness: "continuous",
        display: "per-wheel",
        binding: { kind: "value", semanticId: "tires.tire-pressure" },
      },
      suspensionTravel: {
        source: "direct",
        freshness: "continuous",
        display: "millimeters",
        binding: { kind: "value", semanticId: "suspension.suspension-travel-m" },
      },
      suspensionCompressionBias: {
        source: "unavailable",
        reason: "source-limitation",
      },
    },
  },
  coordSystem: "lmu-world",
  nativeSectors: false,
  getNativeSectorSplits(packet) {
    const lmu = packet.lmu;
    if (lmu?.currentSector1 === undefined || lmu.currentSector1 <= 0) return undefined;
    // currentSector2 is cumulative S1+S2.
    const s2 = lmu.currentSector2 !== undefined && lmu.currentSector2 > lmu.currentSector1 ? lmu.currentSector2 - lmu.currentSector1 : undefined;
    return [lmu.currentSector1, s2];
  },
  appendsDelayedFinishFrame: false,
  authoritativeTrackLength: true,
  steeringCenter: 0,
  steeringRange: 127,
  tireHealthThresholds: { green: 0.85, yellow: 0.7 },
  tireTempThresholds: { cold: 70, warm: 105, hot: 125 },
  // LMU publishes tread-surface temps only (inner/middle/outer bands), so this
  // window is surface, not core. Every compound mirrors the green band of the
  // thresholds above: LMU exposes no per-compound surface target, and wet tires
  // are left out because its wet window is not published anywhere in our data.
  tireTempOptimal: {
    channel: "surface",
    default: { min: 70, max: 105 },
    compounds: { soft: { min: 70, max: 105 }, medium: { min: 70, max: 105 }, hard: { min: 70, max: 105 } },
  },
  suspensionThresholds: { values: [25, 65, 85] },
  suspensionTravelRangeMm: { min: 0, max: 100 },
  tirePressureOptimal: { min: 24, max: 32 },
  brakeTempThresholds: {
    front: { warm: 350, hot: 850 },
    rear: { warm: 300, hot: 800 },
  },

  getCarName(carId: string): string {
    return getLMUCar(carId)?.name ?? carNames.get(carId) ?? carId;
  },

  getTrackName(trackId: string): string {
    return getLMUTrack(trackId)?.name ?? trackNames.get(trackId) ?? trackId;
  },

  getSharedTrackName(trackId: string): string | undefined {
    return getLMUSharedTrackName(trackId) ?? sharedTrackNames.get(trackId);
  },

  getTrackIdByName(name: string): string | undefined {
    return resolveLMUTrack(name)?.id ?? trackIds.get(name.trim().toLowerCase());
  },

  carForwardOffset(yaw) {
    return [Math.sin(yaw), Math.cos(yaw)];
  },

  followViewRotation(yaw) {
    return Math.PI - yaw;
  },
};
