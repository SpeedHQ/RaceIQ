import type { GameId } from "./ids";
import type { TelemetryPacket } from "../telemetry/types";
import type { TireTemperatureRange } from "../racing/live/tire-thresholds";

import type { SemanticMetricBinding } from "./metric-contracts";

export type AnalysisTelemetryMetric =
  | {
      source: "direct";
      freshness: "continuous" | "pit-snapshot" | "static";
      display?: "per-wheel" | "vehicle" | "normalized" | "millimeters" | "cold-pressure";
      binding?: SemanticMetricBinding;
    }
  | {
      source: "derived";
      confidence: "exact" | "high";
      display?: "per-wheel" | "compression-bias";
      binding?: SemanticMetricBinding;
    }
  | {
      source: "unavailable";
      reason: "source-limitation" | "missing-model";
    };

export interface AnalysisTelemetryModel {
  balance: AnalysisTelemetryMetric;
  brakeBias: AnalysisTelemetryMetric;
  gForce: AnalysisTelemetryMetric;
  gripDemand: AnalysisTelemetryMetric;
  traction: AnalysisTelemetryMetric;
  tireTemperature: AnalysisTelemetryMetric;
  surface: AnalysisTelemetryMetric;
  slipRatio: AnalysisTelemetryMetric;
  slipAngle: AnalysisTelemetryMetric;
  lateralSlip: AnalysisTelemetryMetric;
  wheelRotation: AnalysisTelemetryMetric;
  tireHealth: AnalysisTelemetryMetric;
  tireWearRate: AnalysisTelemetryMetric;
  tirePressure: AnalysisTelemetryMetric;
  suspensionTravel: AnalysisTelemetryMetric;
  suspensionCompressionBias: AnalysisTelemetryMetric;
}

export type PacketUnit = "fraction" | "litre" | "celsius" | "fahrenheit" | "psi" | "watt" | "newton-metre";
interface ScalarTelemetrySpec<Unit extends PacketUnit = PacketUnit> {
  packetUnit: Unit;
  binding?: SemanticMetricBinding;
}

/** Presence declares a channel whose values originate in the game source. */
interface TelemetryChannelSpec {
  source: "direct";
  freshness: "continuous" | "pit-snapshot" | "static";
  binding?: SemanticMetricBinding;
}

export interface TelemetryModel {
  /** Set when the native lap counter starts at 0; absent means the first lap is 1. */
  lapNumberBase?: 0;
  fuel: ScalarTelemetrySpec<"fraction" | "litre">;
  tireTemperature: ScalarTelemetrySpec<"celsius" | "fahrenheit">;
  tireCarcassTemperature?: ScalarTelemetrySpec<"celsius" | "fahrenheit">;
  tireSurfaceProfile?: TelemetryChannelSpec;
  tireCarcassProfile?: TelemetryChannelSpec;
  boost?: ScalarTelemetrySpec<"psi">;
  power?: ScalarTelemetrySpec<"watt">;
  ers?: TelemetryChannelSpec;
  torque?: ScalarTelemetrySpec<"newton-metre">;
  brakeTemperature?: ScalarTelemetrySpec<"celsius" | "fahrenheit">;
  tirePressure?: ScalarTelemetrySpec<"psi">;
  clutch?: TelemetryChannelSpec;
  handBrake?: TelemetryChannelSpec;
  weather?: TelemetryChannelSpec;
  pitStatus?: TelemetryChannelSpec;

  /**
   * Analysis-panel semantics. Omitted fields inherit the current cross-game
   * defaults; adapters override only genuine source or model differences.
   */
  analysis?: Partial<AnalysisTelemetryModel>;
}

/** Millimetre travel that spans 0–1 normalized suspension travel. */
export interface SuspensionTravelRangeMm {
  min: number;
  max: number;
  /** Native travel grows as the wheel extends, so normalization flips it and 1 means compressed. */
  extensionPositive?: true;
}

/** Configuration that every game must provide. Shared between server and client. */
export interface GameAdapter {
  /** Unique identifier, e.g. "fm-2023", "f1-2025" */
  id: GameId;

  /** Human-readable display name, e.g. "Forza Motorsport 2023" */
  displayName: string;

  /** Short label for tabs/nav, e.g. "Forza", "F1 25" */
  shortName: string;

  /** Route prefix (no leading slash), e.g. "fm23", "f125" */
  routePrefix: string;

  /** Semantic telemetry capabilities and freshness owned by this game. */
  telemetry: TelemetryModel;

  /** Coordinate system used for track maps */
  coordSystem: string;


  /** Lap sectors are the telemetry-supplied layout (getNativeSectorLayout) rather than RaceIQ geometry. */
  nativeSectors: boolean;

  /** Current-lap sector durations (seconds) the game itself reports; entries stay undefined until the game reports that sector complete. */
  getNativeSectorSplits?(packet: TelemetryPacket): readonly (number | undefined)[] | undefined;

  /** Read the source-defined sector layout from a normalized telemetry frame. When `nativeSectors` is false, it only feeds the lap's separate native split times. */
  getNativeSectorLayout?(packet: TelemetryPacket):
    | {
        starts: number[];
        lapFraction?: number;
        trackLengthM?: number;
      }
    | undefined;

  /** Raw-lap replay should synthesize a finish sample from the following frame. */
  appendsDelayedFinishFrame: boolean;

  /** Telemetry track length must not be refined from observed completed distance. */
  authoritativeTrackLength: boolean;

  /**
   * Returns the world-space forward offset (dx, dz) for rendering the car arrow
   * at a given yaw angle. Accounts for each game's heading convention.
   * ACC: heading=0 = facing +X (heading = atan2(-z, x))
   * Forza/F1: heading=0 = facing +Z
   */
  carForwardOffset(yaw: number): [number, number];

  /**
   * Returns the canvas rotation angle for follow/car view so the car faces up.
   * Derived from the canvas heading angle for each coordinate system:
   *   Forza/F1: canvas_angle = π/2 + yaw  → rotate by π - yaw
   *   ACC:      canvas_angle = π   + yaw  → rotate by π/2 - yaw
   */
  followViewRotation(yaw: number): number;

  /** Steering center in the normalized packet's signed Steer field. */
  steeringCenter: number;

  /** Steering range: abs(max deviation from center) */
  steeringRange: number;

  /** Lateral sign for wheel mounts in Replay's reflected traction-history frame. Defaults to +1. */
  replayTrailMountSign?: -1 | 1;

  /** Resolve a game's car identity. */
  getCarName(carId: string): string;

  /** Resolve a game's track identity. */
  getTrackName(trackId: string): string;

  /** Resolve track identity to shared outline file name, if available. */
  getSharedTrackName?(trackId: string): string | undefined;

  /** Resolve a game-native track name to its identity, if available. */
  getTrackIdByName?(name: string): string | undefined;

  /** Resolve a car name or setup folder to its identity, if it names exactly one car. */
  getCarIdByName?(name: string): string | undefined;

  /** Whether two car identities are one car. Only for games that spell a car in more than one way. */
  isSameCar?(carId: string, otherCarId: string): boolean;

  /** Tire health thresholds — health is 0 (dead) to 1 (fresh) */
  tireHealthThresholds: { green: number; yellow: number };

  /** Tire temp thresholds in °C — blue < cold < green < warm < amber < hot < red */
  tireTempThresholds: { cold: number; warm: number; hot: number };

  /** Optimal working temperature per tire compound (°C) for the channel the
   *  game actually measures. `channel` names that channel (`carcass` default, or
   *  `surface` for games that only publish tread temps). `default` covers
   *  unlisted compounds; games without it fall back to
   *  `tireTempThresholds.cold`/`warm`. */
  tireTempOptimal?: {
    channel?: "carcass" | "surface";
    default: TireTemperatureRange;
    compounds?: Record<string, TireTemperatureRange>;
  };

  /** Suspension travel color thresholds and millimeter rendering behavior. */
  suspensionThresholds: {
    values: number[];
    millimeterMode?: "absolute" | "centered";
    /** The game has no fixed zero for travel, so colors are placed around each corner's own parked height. */
    calibrateFromIdle?: boolean;
  };

  /**
   * Millimetre travel that spans 0–1 normalized suspension travel. Every view
   * (packet normalization, data panels, 3D springs) scales travel with this range.
   * `extensionPositive`: native travel grows as the wheel extends, so 1 means compressed after flipping.
   */
  suspensionTravelRangeMm: SuspensionTravelRangeMm;

  /** Optimal tire pressure range in PSI — shown green when in range, blue
   *  below, orange above. Games that need class-aware windows (e.g. ACC's
   *  GT3/GT4/TCX split) resolve this server-side via a game-specific API. */
  tirePressureOptimal?: { min: number; max: number };

  /** Brake temp thresholds in °C — front/rear have different working ranges */
  brakeTempThresholds?: {
    front: { warm: number; hot: number };
    rear: { warm: number; hot: number };
  };

  /** Car class names (e.g. Forza: D/C/B/A/S/R/P/X) — undefined if N/A */
  carClassNames?: Record<number, string>;

  /** Drivetrain names (e.g. FWD/RWD/AWD) — undefined if N/A */
  drivetrainNames?: Record<number, string>;
}
