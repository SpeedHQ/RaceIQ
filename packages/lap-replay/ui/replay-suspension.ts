import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import { frontRearHeave, isTravelQuad, leftRightHeave, normalizeSuspensionTravel, normalizeTravelToStops, sceneSuspensionHeaveProfile, suspensionCornerThresholds, suspensionHeave, type SuspensionHeaveProfile, type SuspensionThresholds } from "@raceiq/scene-3d/suspension";
import type { SuspensionCorners } from "@raceiq/shared/telemetry/suspension-idle";
import type { SpectateLap, SpectateReading, SpectateSample } from "@raceiq/lap-replay-contracts";

/**
 * Scene projection of each game's native pitch/roll. Telemetry keeps native signs;
 * the renderer multiplies by these so positive scene pitch raises the nose (+X) and
 * positive scene roll lowers the right side (+Z). Signs come from real recordings:
 * pitch follows road grade and front/rear suspension compression; roll follows
 * high-frequency left/right compression and turn direction in scene space.
 * See docs/reference/motion-attitude.md.
 */
export const SCENE_ATTITUDE_SIGNS: Readonly<Record<GameId, { readonly pitch: 1 | -1; readonly roll: 1 | -1 }>> = {
  "fm-2023": { pitch: -1, roll: -1 },
  "f1-2025": { pitch: -1, roll: 1 },
  acc: { pitch: 1, roll: -1 },
  "ac-evo": { pitch: 1, roll: 1 },
  iracing: { pitch: -1, roll: -1 },
  lmu: { pitch: 1, roll: 1 },
  ams2: { pitch: 1, roll: 1 },
  raceroom: { pitch: 1, roll: 1 }, // Native signs retained pending in-game calibration.
  gt7: { pitch: 1, roll: 1 }, // Preserve native attitude pending recording calibration.
};

/**
 * Spring tint travel per wheel, 0..1 with 1 compressed. A known AC EVO setup puts 1 where the
 * bumpstop engages; otherwise the game's own normalized travel, else the game's shared travel range.
 */
export function replaySpringTravel(values: SpectateReading["values"], lap: SpectateLap | null, gameId: GameId, profile: SuspensionHeaveProfile | null): readonly number[] | null {
  const raw = values["suspension.suspension-travel-m"];
  const stops = lap && "suspensionStops" in lap.replay ? lap.replay.suspensionStops : null;
  const toStops = stops ? normalizeTravelToStops(raw, profile, stops.bumpstopM) : null;
  if (toStops) return toStops;
  const normalized = values["suspension.norm-suspension-travel"];
  if (isTravelQuad(normalized)) return normalized;
  return isTravelQuad(raw) ? normalizeSuspensionTravel(raw, getGame(gameId).suspensionTravelRangeMm) : null;
}

const springThresholds = new WeakMap<SpectateLap["replay"], { profile: SuspensionHeaveProfile | null; thresholds: SuspensionThresholds }>();

/** Spring tint thresholds per wheel, around the parked height on the same scale as `replaySpringTravel`. */
export function replaySpringThresholds(lap: SpectateLap | null, gameId: GameId, profile: SuspensionHeaveProfile | null): SuspensionThresholds {
  const { values } = getGame(gameId).suspensionThresholds;
  if (!lap) return suspensionCornerThresholds(values, null);
  const cached = springThresholds.get(lap.replay);
  if (cached?.profile === profile) return cached.thresholds;
  const idle = "suspensionIdle" in lap.replay ? lap.replay.suspensionIdle : null;
  const rest = idle ? replaySpringTravel({ "suspension.suspension-travel-m": idle.travelM, "suspension.norm-suspension-travel": idle.norm }, lap, gameId, profile) : null;
  const thresholds = suspensionCornerThresholds(values, rest as SuspensionCorners | null);
  springThresholds.set(lap.replay, { profile, thresholds });
  return thresholds;
}

/**
 * Per-lap gains, in scene radians per metre, from suspension heave to chassis attitude relative to the
 * road: pitch per front-minus-rear compression, roll per left-minus-right compression.
 */
export interface ChassisAttitudeFit {
  readonly pitch: number;
  readonly roll: number;
}

/** Half-width of the moving mean removed before fitting; strips road grade and banking. */
const HIGH_PASS_SECONDS = 0.5;
const MIN_FIT_SAMPLES = 20;

/** Subtracts a centred moving mean of ±HIGH_PASS_SECONDS from time-ordered values, in place. */
function highPass(values: Float64Array, times: Float64Array) {
  const means = new Float64Array(values.length);
  let from = 0, to = 0, sum = 0;
  for (let index = 0; index < values.length; index++) {
    while (to < values.length && times[to]! <= times[index]! + HIGH_PASS_SECONDS) sum += values[to++]!;
    while (times[from]! < times[index]! - HIGH_PASS_SECONDS) sum -= values[from++]!;
    means[index] = sum / (to - from);
  }
  for (let index = 0; index < values.length; index++) values[index]! -= means[index]!;
}

/** Least-squares slope through the origin of `y` on `x`. */
function slope(x: Float64Array, y: Float64Array) {
  let xy = 0, xx = 0;
  for (let index = 0; index < x.length; index++) { xy += x[index]! * y[index]!; xx += x[index]! * x[index]!; }
  return xx > 0 ? xy / xx : 0;
}

/**
 * Fits how recorded attitude follows suspension heave over the lap. Recorded pitch and roll are the
 * chassis in the world, so they carry road grade and banking; both change slowly, so the fit uses
 * high-passed signals only. The gains absorb unknown motion ratios and each game's wheel-to-scene side
 * mapping. Pitch is held at or below zero: compressing the front can only lower the nose.
 * Null when the samples lack enough readings with attitude and four-wheel travel. Pure: callers cache
 * the result per lap and recompute when the samples change.
 */
export function sceneChassisAttitudeFit(samples: readonly SpectateSample[], gameId: GameId, profile: SuspensionHeaveProfile | null): ChassisAttitudeFit | null {
  const signs = SCENE_ATTITUDE_SIGNS[gameId];
  const times = new Float64Array(samples.length), pitch = new Float64Array(samples.length), roll = new Float64Array(samples.length);
  const frontRear = new Float64Array(samples.length), leftRight = new Float64Array(samples.length);
  const heave = [0, 0, 0, 0];
  let count = 0;
  for (const sample of samples) {
    const samplePitch = sample.values["motion.pitch"], sampleRoll = sample.values["motion.roll"];
    if (typeof samplePitch !== "number" || !Number.isFinite(samplePitch) || typeof sampleRoll !== "number" || !Number.isFinite(sampleRoll)) continue;
    if (!suspensionHeave(sample.values["suspension.suspension-travel-m"], profile, heave)) continue;
    times[count] = sample.time;
    pitch[count] = samplePitch * signs.pitch;
    roll[count] = sampleRoll * signs.roll;
    frontRear[count] = frontRearHeave(heave);
    leftRight[count] = leftRightHeave(heave);
    count++;
  }
  if (count < MIN_FIT_SAMPLES) return null;
  const fitTimes = times.subarray(0, count);
  const series = [pitch, roll, frontRear, leftRight].map(values => values.subarray(0, count));
  for (const values of series) highPass(values, fitTimes);
  return { pitch: Math.min(0, slope(series[2]!, series[0]!)), roll: slope(series[3]!, series[1]!) };
}

/**
 * Chassis pitch and roll relative to the road, in scene radians, from one reading's heave in metres
 * (FL, FR, RL, RR, positive = compressed past the lap median).
 */
export function chassisAttitude(heave: readonly number[], fit: ChassisAttitudeFit, out: { pitch: number; roll: number }) {
  out.pitch = fit.pitch * frontRearHeave(heave);
  out.roll = fit.roll * leftRightHeave(heave);
  return out;
}

/** Heave profile and chassis fit for one lap's samples, valid while those samples are unchanged. */
export interface LapSuspension {
  readonly samples: readonly SpectateSample[];
  /** Sample count the profile and fit were computed from; Spectate appends detail samples after the first load. */
  readonly count: number;
  readonly gameId: GameId;
  readonly profile: SuspensionHeaveProfile | null;
  readonly fit: ChassisAttitudeFit | null;
}

/** Returns `previous` while the samples, their count and the game are unchanged; otherwise recomputes both. */
export function resolveLapSuspension(previous: LapSuspension | null, samples: readonly SpectateSample[], gameId: GameId): LapSuspension {
  if (previous && previous.samples === samples && previous.count === samples.length && previous.gameId === gameId) return previous;
  const profile = sceneSuspensionHeaveProfile(samples, gameId);
  return { samples, count: samples.length, gameId, profile, fit: sceneChassisAttitudeFit(samples, gameId, profile) };
}
