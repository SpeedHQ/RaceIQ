import type { LdChannel, LdLog } from "@raceiq/game-sdk/motec/ld";
import { findChannel } from "@raceiq/game-sdk/motec/ld";
import type { PedalUnit } from "@raceiq/shared/telemetry/types";
import { fitLapToTrack } from "@raceiq/game-sdk/tracks/calibration";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";

export const MOTEC_SYNTH_HZ = 60;
export const MOTEC_STEER_LOCK_DEG = 240;
const MIN_LAP_SECONDS = 30;
const G = 9.80665;
const MIN_SPEED_FOR_CURVATURE_MS = 3;
const FULL_LAP_TURN_RAD = Math.PI * 2;

export const MOTEC_CHANNELS = {
  speed: ["SPEED", "GROUND_SPEED", "Ground Speed"],
  throttle: ["THROTTLE", "Throttle Pos", "THROTTLE_POS"],
  brake: ["BRAKE", "Brake Pos", "BRAKE_POS"],
  clutch: ["CLUTCH"],
  steer: ["STEERANGLE", "STEER_ANGLE", "Steering Angle"],
  rpm: ["RPMS", "RPM", "Engine RPM", "EN_RPM"],
  gear: ["GEAR"],
  gLat: ["G_LAT", "G Force Lat"],
  gLon: ["G_LON", "G Force Long"],
  yawRate: ["ROTY", "YAW_RATE"],
  fuel: ["FUEL_LEVEL", "FUEL", "EN_FUEL_LEVEL"],
  tc: ["TC"],
  abs: ["ABS"],
  brakeTemp: (c: string) => [`BRAKE_TEMP_${c}`],
  tyrePress: (c: string) => [`TYRE_PRESS_${c}`],
  tyreTemp: (c: string) => [`TYRE_TAIR_${c}`, `TYRE_TEMP_${c}`],
  suspTravel: (c: string) => [`SUS_TRAVEL_${c}`],
  wheelSpeed: (c: string) => [`WHEEL_SPEED_${c}`],
} as const;

export const MOTEC_CORNERS = ["LF", "RF", "LR", "RR"] as const;

export const MOTEC_IMPORT_LIMITATIONS = [
  "Racing line is drawn from an estimated path: speed is integrated using logged yaw rate, with lateral G force as the fallback when yaw is unavailable. It can drift, so use it to compare lap shape — not exact track position.",
  "Steering is normalised against an assumed 240° lock — MoTeC does not export the car's steering lock.",
  "Suspension and wheel-speed channels are logged by MoTeC at 200 Hz and are resampled down to 60 Hz.",
  "Sector times are recomputed from track geometry, not read from the log.",
] as const;

export interface DeadReckonedPath {
  x: Float64Array; z: Float64Array; vx: Float64Array; vz: Float64Array;
  heading: Float64Array;
  yawFromLateralG: boolean;
}

export interface PreparedKunosMotecCapture {
  inputFrames: { steer: number; throttle: number; brake: number };
  frameCount: number; dt: number; windows: Array<[number, number]>; lapIndexOf: Int32Array;
  sessionDistanceM: Float64Array; lapDistanceM: Float64Array; lapLengthM: number;
  path: DeadReckonedPath; speedKmh: Float64Array; throttle: Float64Array; brake: Float64Array; rawThrottle: Float64Array; rawBrake: Float64Array; rawThrottleUnit: PedalUnit; rawBrakeUnit: PedalUnit;
  clutch: Float64Array; steerDegrees: Float64Array; rpm: Float64Array; gear: Float64Array;
  lateralG: Float64Array; longitudinalG: Float64Array; yawRate: Float64Array; fuel: Float64Array;
  tc: Float64Array; abs: Float64Array; brakeTemperature: Float64Array[];
  tyrePressure: Float64Array[]; tyreTemperature: Float64Array[]; suspensionTravel: Float64Array[];
  suspensionTravelUnits: string; wheelSpeed: Float64Array[]; missingChannels: string[];
}

function peakAbs(values: Float64Array): number {
  let peak = 0;
  for (const value of values) peak = Math.max(peak, Math.abs(value));
  return peak;
}
function pick(log: LdLog, names: readonly string[]): LdChannel | undefined {
  for (const name of names) { const channel = findChannel(log, name); if (channel) return channel; }
  return undefined;
}
function resample(channel: LdChannel | undefined, frames: number, dt: number): Float64Array {
  const out = new Float64Array(frames);
  if (!channel || channel.samples.length === 0 || channel.effectiveFreq <= 0) return out;
  const last = channel.samples.length - 1;
  for (let i = 0; i < frames; i++) {
    const index = Math.round(i * dt * channel.effectiveFreq);
    out[i] = channel.samples[Math.max(0, Math.min(last, index))] ?? 0;
  }
  return out;
}
const pedalUnit = (values: Float64Array, unit?: string): PedalUnit => unit === "%" || peakAbs(values) > 1.5 ? "percent" : "fraction";
function normalizePedal(values: Float64Array, unit?: string): Float64Array {
  const scale = pedalUnit(values, unit) === "percent" ? 0.01 : 1;
  const out = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) out[i] = Math.max(0, Math.min(1, values[i]! * scale));
  return out;
}
function speedToKmh(values: Float64Array, channel: LdChannel | undefined): Float64Array {
  const unit = (channel?.unit ?? "").toLowerCase();
  const factor = unit.includes("m/s") || unit === "ms" ? 3.6 : unit.includes("mph") ? 1.609344 : 1;
  if (factor === 1) return values;
  const out = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) out[i] = values[i]! * factor;
  return out;
}
/** Turn rate implied by lateral G, in rad/s; meaningless near standstill. */
function yawRateFromLateralG(lateralG: number, speedMs: number): number {
  return speedMs > MIN_SPEED_FOR_CURVATURE_MS ? lateralG * G / speedMs : 0;
}
export function deadReckonPath(
  speedKmh: Float64Array, yawRate: Float64Array, gLat: Float64Array,
  lapIndexOf: Int32Array, dt: number, yawUnit: string,
  reconstructedHeading?: Float64Array, closedLapMask?: Uint8Array,
): DeadReckonedPath {
  const frames = speedKmh.length;
  const x = new Float64Array(frames), z = new Float64Array(frames);
  const vx = new Float64Array(frames), vz = new Float64Array(frames);
  const headingOut = new Float64Array(frames);
  const hasYaw = reconstructedHeading !== undefined || peakAbs(yawRate) > 0;
  const yawToRad = /deg|°/i.test(yawUnit) ? Math.PI / 180 : 1;
  let heading = 0, px = 0, pz = 0;
  for (let i = 0; i < frames; i++) {
    const lapStart = i === 0 || lapIndexOf[i] !== lapIndexOf[i - 1];
    if (lapStart) { heading = 0; px = 0; pz = 0; }
    const speed = speedKmh[i]! / 3.6;
    const omega = hasYaw ? yawRate[i]! * yawToRad : yawRateFromLateralG(gLat[i]!, speed);
    if (reconstructedHeading) heading = reconstructedHeading[i]!;
    else if (!lapStart) heading += omega * dt;
    const cx = Math.sin(heading) * speed, cz = Math.cos(heading) * speed;
    if (!lapStart) { px += cx * dt; pz += cz * dt; }
    vx[i] = cx; vz[i] = cz; x[i] = px; z[i] = pz; headingOut[i] = heading;
  }
  closeLapLoops(x, z, lapIndexOf, closedLapMask);
  return { x, z, vx, vz, heading: headingOut, yawFromLateralG: !hasYaw };
}
function closeLapLoops(x: Float64Array, z: Float64Array, lapIndexOf: Int32Array, mask?: Uint8Array): void {
  if (x.length === 0) return;
  const lastLap = lapIndexOf[x.length - 1]!;
  let start = 0;
  for (let i = 1; i <= x.length; i++) {
    if (i < x.length && lapIndexOf[i] === lapIndexOf[start]) continue;
    const end = i - 1, span = end - start;
    if ((mask ? !!mask[lapIndexOf[start]!] : lapIndexOf[start]! !== lastLap) && span > 0) {
      const errX = x[end]! - x[start]!, errZ = z[end]! - z[start]!;
      for (let j = start; j <= end; j++) { const t = (j - start) / span; x[j] -= errX * t; z[j] -= errZ * t; }
    }
    start = i;
  }
}
function applyPathTransform(path: DeadReckonedPath, start: number, endExclusive: number, transform: { scale: number; rotation: number; tx: number; tz: number }): void {
  const { scale, rotation, tx, tz } = transform;
  const cos = Math.cos(rotation), sin = Math.sin(rotation);
  for (let i = start; i < endExclusive; i++) {
    const x = path.x[i]!, z = path.z[i]!;
    const vx = path.vx[i]!, vz = path.vz[i]!;
    path.x[i] = scale * (cos * x - sin * z) + tx;
    path.z[i] = scale * (sin * x + cos * z) + tz;
    path.vx[i] = scale * (cos * vx - sin * vz);
    path.vz[i] = scale * (sin * vx + cos * vz);
    path.heading[i] = Math.atan2(Math.sin(path.heading[i]! - rotation), Math.cos(path.heading[i]! - rotation));
  }
}

function alignPathWindowToTrack(path: DeadReckonedPath, start: number, endExclusive: number, outline: ReadonlyArray<{ x: number; z: number }>, anchorAtEnd: boolean): void {
  const anchor = anchorAtEnd ? endExclusive - 1 : start;
  let tangent: number | undefined;
  for (let i = 1; i < outline.length; i++) {
    const outlineDx = outline[i]!.x - outline[i - 1]!.x, outlineDz = outline[i]!.z - outline[i - 1]!.z;
    if (Math.hypot(outlineDx, outlineDz) > 1e-6) { tangent = Math.atan2(outlineDx, outlineDz); break; }
  }
  if (tangent === undefined) return;
  const rotation = tangent - path.heading[anchor]!, cos = Math.cos(rotation), sin = Math.sin(rotation);
  const ax = path.x[anchor]!, az = path.z[anchor]!;
  for (let i = start; i < endExclusive; i++) {
    const vx = path.vx[i]!;
    const vz = path.vz[i]!;
    const dx = path.x[i]! - ax, dz = path.z[i]! - az;
    path.x[i] = outline[0]!.x + dx * cos + dz * sin;
    path.z[i] = outline[0]!.z - dx * sin + dz * cos;
    path.vx[i] = vx * cos + vz * sin;
    path.vz[i] = -vx * sin + vz * cos;
    path.heading[i] = Math.atan2(Math.sin(path.heading[i]! + rotation), Math.cos(path.heading[i]! + rotation));
  }
}

export function alignPathToTrack(path: DeadReckonedPath, lapIndexOf: Int32Array, gameId: "acc" | "ac-evo", trackId: string, anchorLeadingAtEnd: boolean): void {
  const outline = tryGetServerGame(gameId)?.trackGeometry?.outline(trackId);
  if (!outline || outline.length < 2 || path.x.length === 0) return;
  let start = 0;
  for (let i = 1; i <= path.x.length; i++) {
    if (i < path.x.length && lapIndexOf[i] === lapIndexOf[start]) continue;
    const endExclusive = i;
    const fit = fitLapToTrack(
      Array.from({ length: endExclusive - start }, (_, index) => ({ x: path.x[start + index]!, z: path.z[start + index]! })),
      outline,
    );
    if (fit && fit.rmse < 150 && fit.transform.scale > 0 && fit.transform.scale <= 10) {
      applyPathTransform(path, start, endExclusive, fit.transform);
    } else {
      alignPathWindowToTrack(path, start, endExclusive, outline, start === 0 && anchorLeadingAtEnd);
    }
    start = i;
  }
}

export function lapWindows(beacons: number[], duration: number): Array<[number, number]> {
  const splits = beacons.filter((time) => time > 0 && time < duration).sort((a, b) => a - b);
  const bounds = [0, ...splits, duration];
  const windows: Array<[number, number]> = [];
  let start = bounds[0]!;
  for (let i = 1; i < bounds.length; i++) {
    const end = bounds[i]!;
    if (end - start < MIN_LAP_SECONDS && i < bounds.length - 1) continue;
    windows.push([start, end]); start = end;
  }
  if (windows.length === 0) windows.push([0, duration]);
  return windows;
}

/** Synthesised frames backed by the channel's logged samples. */
function availableFrames(channel: LdChannel | undefined, dt: number): number {
  return channel && channel.effectiveFreq > 0 && channel.samples.length ? Math.ceil((channel.samples.length - 0.5) / (dt * channel.effectiveFreq)) : 0;
}

/** Suspension travel in metres; AC EVO travel is centred on its mean. */
function suspensionTravelMetres(log: LdLog, corner: string, frames: number, dt: number, gameId: "acc" | "ac-evo"): Float64Array {
  const values = resample(pick(log, MOTEC_CHANNELS.suspTravel(corner)), frames, dt);
  const unit = findChannel(log, `SUS_TRAVEL_${corner}`)?.unit ?? "";
  if (/^(mm|millimet(er|re)s?)$/i.test(unit.trim())) for (let i = 0; i < values.length; i++) values[i] /= 1000;
  if (gameId === "ac-evo") {
    let mean = 0; for (const value of values) mean += value; mean /= Math.max(1, values.length);
    for (let i = 0; i < values.length; i++) values[i] -= mean;
  }
  return values;
}

/** Laps between two beacons, whose path must end where it started. */
function closedLaps(lapCount: number, gameId: "acc" | "ac-evo"): Uint8Array {
  const mask = new Uint8Array(lapCount);
  if (gameId === "ac-evo") for (let i = 1; i < lapCount - 1; i++) mask[i] = 1;
  return mask;
}

function integrateLapDistances(speedKmh: Float64Array, windows: ReadonlyArray<readonly [number, number]>, dt: number): Pick<PreparedKunosMotecCapture, "lapIndexOf" | "sessionDistanceM" | "lapDistanceM"> {
  const frames = speedKmh.length;
  const lapIndexOf = new Int32Array(frames);
  const sessionDistanceM = new Float64Array(frames), lapDistanceM = new Float64Array(frames);
  let lap = 0, session = 0, lapStartDist = 0;

  for (let i = 0; i < frames; i++) {
    while (lap < windows.length - 1 && i * dt >= windows[lap]![1]) { lap++; lapStartDist = session; }
    if (i > 0) session += speedKmh[i]! / 3.6 * dt;
    lapIndexOf[i] = lap; sessionDistanceM[i] = session; lapDistanceM[i] = session - lapStartDist;
  }
  return { lapIndexOf, sessionDistanceM, lapDistanceM };
}

/** Longest completed lap, or the distance covered so far when no lap completed. */
function measuredLapLength(lapIndexOf: Int32Array, lapDistanceM: Float64Array, lapCount: number): number {
  const frames = lapIndexOf.length;
  let lapLengthM = 0;
  for (let i = 0; i < frames; i++) {
    const endsLap = i + 1 >= frames || lapIndexOf[i + 1] !== lapIndexOf[i];
    if (endsLap && lapIndexOf[i]! < lapCount - 1) lapLengthM = Math.max(lapLengthM, lapDistanceM[i]!);
  }
  return lapLengthM === 0 ? lapDistanceM[frames - 1] ?? 0 : lapLengthM;
}

export function prepareKunosMotecCapture(log: LdLog, beacons: number[], profile: { gameId: "acc" | "ac-evo"; trackId?: string } = { gameId: "acc" }): PreparedKunosMotecCapture {
  const dt = 1 / MOTEC_SYNTH_HZ;
  if (!(log.duration > 0)) throw new Error("MoTeC log has no usable duration");
  const frameCount = Math.max(1, Math.floor(log.duration * MOTEC_SYNTH_HZ));
  const missingChannels: string[] = [];
  const take = (names: readonly string[]) => { const channel = pick(log, names); if (!channel) missingChannels.push(names[0]!); return channel; };
  const speedCh = take(MOTEC_CHANNELS.speed);
  const speedKmh = speedToKmh(resample(speedCh, frameCount, dt), speedCh);
  const throttleCh = take(MOTEC_CHANNELS.throttle), brakeCh = take(MOTEC_CHANNELS.brake), steerCh = take(MOTEC_CHANNELS.steer);
  const inputFrames = { steer: availableFrames(steerCh, dt), throttle: availableFrames(throttleCh, dt), brake: availableFrames(brakeCh, dt) };
  const rawThrottle = resample(throttleCh, frameCount, dt), rawBrake = resample(brakeCh, frameCount, dt);
  const rawThrottleUnit = pedalUnit(rawThrottle, throttleCh?.unit), rawBrakeUnit = pedalUnit(rawBrake, brakeCh?.unit);
  const throttle = normalizePedal(rawThrottle, throttleCh?.unit);
  const brake = normalizePedal(rawBrake, brakeCh?.unit);
  const clutch = normalizePedal(resample(pick(log, MOTEC_CHANNELS.clutch), frameCount, dt));
  const steerDegrees = resample(steerCh, frameCount, dt);
  const rpm = resample(take(MOTEC_CHANNELS.rpm), frameCount, dt);
  const gear = resample(take(MOTEC_CHANNELS.gear), frameCount, dt);
  const lateralG = resample(take(MOTEC_CHANNELS.gLat), frameCount, dt);
  const longitudinalG = resample(take(MOTEC_CHANNELS.gLon), frameCount, dt);
  const yawCh = pick(log, MOTEC_CHANNELS.yawRate), yawRate = resample(yawCh, frameCount, dt);
  const tc = resample(pick(log, MOTEC_CHANNELS.tc), frameCount, dt);
  const abs = resample(pick(log, MOTEC_CHANNELS.abs), frameCount, dt);
  const fuel = resample(pick(log, MOTEC_CHANNELS.fuel), frameCount, dt);
  const brakeTemperature = MOTEC_CORNERS.map((c) => resample(pick(log, MOTEC_CHANNELS.brakeTemp(c)), frameCount, dt));
  const tyrePressure = MOTEC_CORNERS.map((c) => resample(pick(log, MOTEC_CHANNELS.tyrePress(c)), frameCount, dt));
  const tyreTemperature = MOTEC_CORNERS.map((c) => resample(pick(log, MOTEC_CHANNELS.tyreTemp(c)), frameCount, dt));
  const suspensionTravel = MOTEC_CORNERS.map((c) => suspensionTravelMetres(log, c, frameCount, dt, profile.gameId));
  const wheelSpeed = MOTEC_CORNERS.map((c) => resample(pick(log, MOTEC_CHANNELS.wheelSpeed(c)), frameCount, dt));
  const windows = lapWindows(beacons, log.duration);
  const closedLapMask = closedLaps(windows.length, profile.gameId);
  const { lapIndexOf, sessionDistanceM, lapDistanceM } = integrateLapDistances(speedKmh, windows, dt);
  const lapLengthM = measuredLapLength(lapIndexOf, lapDistanceM, windows.length);
  const reconstructedHeading = profile.gameId === "ac-evo" && yawCh
    ? reconstructYawHeading(yawCh, frameCount, dt, windows, closedLapMask) : undefined;
  const path = deadReckonPath(speedKmh, yawRate, lateralG, lapIndexOf, dt, yawCh?.unit ?? "", reconstructedHeading, closedLapMask);
  if (profile.trackId !== undefined) alignPathToTrack(path, lapIndexOf, profile.gameId, profile.trackId, windows.length > 1);
  return { inputFrames, frameCount, dt, windows, lapIndexOf, sessionDistanceM, lapDistanceM, lapLengthM, path, speedKmh, throttle, brake, rawThrottle, rawBrake, rawThrottleUnit, rawBrakeUnit, clutch, steerDegrees, rpm, gear, lateralG, longitudinalG, yawRate, fuel, tc, abs, brakeTemperature, tyrePressure, tyreTemperature, suspensionTravel, suspensionTravelUnits: findChannel(log, "SUS_TRAVEL_LF")?.unit ?? "", wheelSpeed, missingChannels };
}

export function reconstructYawHeading(channel: LdChannel, frames: number, dt: number, windows: ReadonlyArray<readonly [number, number]>, closedLapMask: Uint8Array): Float64Array {
  const out = new Float64Array(frames);
  if (!channel.samples.length || !(channel.effectiveFreq > 0)) return out;
  const scale = /deg|°/i.test(channel.unit) ? Math.PI / 180 : 1;
  const sampleAt = (time: number) => {
    const p = Math.max(0, Math.min(channel.samples.length - 1, time * channel.effectiveFreq));
    const i = Math.floor(p), f = p - i;
    return ((channel.samples[i] ?? 0) * (1 - f) + (channel.samples[Math.min(i + 1, channel.samples.length - 1)] ?? 0) * f) * scale;
  };
  const biasByLap = windows.map(([start, end], lap) => {
    if (!closedLapMask[lap] || end <= start) return 0;
    let integral = 0;
    const steps = Math.max(1, Math.round((end - start) / dt));
    for (let j = 0; j < steps; j++) {
      const a = start + j * dt, b = Math.min(end, a + dt);
      integral += (sampleAt(a) + sampleAt(b)) * 0.5 * (b - a);
    }
    return (integral - Math.sign(integral || 1) * FULL_LAP_TURN_RAD) / (end - start);
  });
  for (let i = 1; i < frames; i++) {
    const t = i * dt, prev = (i - 1) * dt;
    let bias = 0;
    for (let lap = 0; lap < windows.length; lap++) if (t >= windows[lap]![0] && t <= windows[lap]![1]) bias = biasByLap[lap] ?? 0;
    out[i] = out[i - 1]! + ((sampleAt(prev) - bias) + (sampleAt(t) - bias)) * 0.5 * dt;
  }
  return out;
}
