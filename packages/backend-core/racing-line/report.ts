import { resolve } from "node:path";
import { envelopeInsufficiency, envelopeLimits } from "@raceiq/analysis-core/racing/analysis/laps/grip-envelope";
import { getLapMetaForProfileScope, type LapWithTelemetry } from "@raceiq/backend-core/db/lap-read-queries";
import { getTuneAssignment } from "@raceiq/db/tune-queries";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import type { TrackGeometry } from "@raceiq/game-sdk/games/types";
import { tryGetGame } from "@raceiq/shared/games/registry";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { cornerTargets, GT3_LIMITS, minimumCurvatureLine, speedProfile, type VehicleLimits } from "@raceiq/shared/racing/tracks/racing-line";
import type { PersonalRacingLine, RacingLineBasisScope } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { PERSONAL_LINE_APPROACH, RACING_LINE_APPROACHES, type RacingLineApproach } from "./approaches";
import { chooseBasisLaps, lapSetHash, racingLineBuildInputFromLaps } from "./build";
import { fitBasisEnvelope, solveRacingLine } from "./solve";

const OPEN_ROUTE_GAP_METRES = 50;
const BRAKE_ON = 0.1 * 255;
const FULL_THROTTLE = 0.95 * 255;
const LAP_SAMPLE_METRES = 2;

const r1 = (v: number) => Math.round(v * 10) / 10;
const flat = (points: readonly Point[]) => points.flatMap((p) => [r1(p.x), r1(p.z)]);

function polylineLength(points: readonly Point[]) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  return total;
}

type ReadyPersonalLine = Extract<PersonalRacingLine, { status: "ready" }>;

interface ApproachCorner {
  x: number;
  z: number;
  v: number;
  at: number;
}

interface ApproachTrace {
  name: string;
  description: string;
  points: number[];
  along: number[];
  speed: number[];
  length: number;
  lapTime: number;
  solveMs: number;
  corners: { brake: ApproachCorner; apex: ApproachCorner; throttle: ApproachCorner }[];
}

function trackLimits(
  gameId: LapWithTelemetry["gameId"],
  boundary: TrackGeometry,
  basisLaps: readonly LapWithTelemetry[],
  scope: RacingLineBasisScope,
) {
  const count = basisLaps.length;
  const context = `${scope} scope, ${count} basis lap${count === 1 ? "" : "s"}`;
  if (count < 2) {
    return {
      limits: GT3_LIMITS,
      source: `GT3 limits (not enough lap data for an envelope: need at least 2 basis laps; ${context})`,
    };
  }
  const { fitted } = fitBasisEnvelope({
    gameId,
    telemetry: basisLaps.map((lap) => lap.telemetry),
    leftEdge: boundary.leftEdge,
    rightEdge: boundary.rightEdge,
    pitLane: boundary.pitLane,
  });
  const missing = envelopeInsufficiency(fitted);
  if (missing) {
    return {
      limits: GT3_LIMITS,
      source: `GT3 limits (not enough lap data for an envelope: ${missing}; ${context})`,
    };
  }
  const limits = envelopeLimits(fitted);
  if (!limits) {
    return {
      limits: GT3_LIMITS,
      source: `GT3 limits (not enough lap data for an envelope: no envelope limits; ${context})`,
    };
  }
  return { limits, source: `personal grip envelope (${context})` };
}

function solveApproach(approach: RacingLineApproach, left: Point[], right: Point[], spacing: number, limits: VehicleLimits): ApproachTrace {
  const started = performance.now();
  const line = minimumCurvatureLine(left, right, { spacing, margin: 1.2, ...approach.options(limits) });
  const profile = speedProfile(line.points, limits);
  const at = (i: number) => ({ x: r1(line.points[i].x), z: r1(line.points[i].z), at: r1(profile.distance[i]), v: r1(profile.speed[i]) });
  return {
    name: approach.name,
    description: approach.description,
    points: flat(line.points),
    along: Array.from(profile.distance, r1),
    speed: Array.from(profile.speed, r1),
    length: r1(profile.length),
    lapTime: Math.round(profile.lapTime * 1000) / 1000,
    solveMs: Math.round(performance.now() - started),
    corners: cornerTargets(profile, limits).map((t) => ({ brake: at(t.brakeIndex), apex: at(t.apexIndex), throttle: at(t.fullThrottleIndex) })),
  };
}

/** `at` is lap distance in metres from the lap's first frame. */
interface LapEvent { type: "brake" | "apex" | "throttle"; x: number; z: number; v: number; at: number }

interface LapTrace {
  id: number;
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
  carId: string | null;
  basisLap: boolean;
  /** Flat x, z pairs sampled every 2 m and at every pedal-phase change. */
  path: number[];
  /** Per path point: 0 partial throttle or coast, 1 braking, 2 full throttle. */
  phase: number[];
  /** Per path point: lap distance in metres and speed in m/s. */
  dist: number[];
  speed: number[];
  events: LapEvent[];
}

const phaseOf = (p: TelemetryPacket) => (p.Brake > BRAKE_ON ? 1 : p.Accel >= FULL_THROTTLE ? 2 : 0);

function lapStart(packets: readonly TelemetryPacket[]) {
  const first = packets.find((p) => Number.isFinite(p.DistanceTraveled));
  return first?.DistanceTraveled ?? 0;
}

const shouldSample = (current: number, lastPhase: number, at: number, lastAt: number) => current !== lastPhase || at - lastAt >= LAP_SAMPLE_METRES;

function sampleLap(packets: readonly TelemetryPacket[], start: number) {
  const path: number[] = [], phase: number[] = [], dist: number[] = [], speed: number[] = [];
  let lastAt = -Infinity, lastPhase = -1;
  for (const p of packets) {
    const at = r1(p.DistanceTraveled - start);
    if (!Number.isFinite(at)) continue;
    const current = phaseOf(p);
    if (!shouldSample(current, lastPhase, at, lastAt)) continue;
    path.push(r1(p.PositionX), r1(p.PositionZ));
    phase.push(current);
    dist.push(at);
    speed.push(r1(p.Speed));
    lastAt = at;
    lastPhase = current;
  }
  return { path, phase, dist, speed };
}

const lapEvent = (type: LapEvent["type"], p: TelemetryPacket, start: number): LapEvent => ({
  type, x: r1(p.PositionX), z: r1(p.PositionZ), v: r1(p.Speed), at: r1(p.DistanceTraveled - start),
});

interface EventState {
  braking: boolean;
  awaitingThrottle: boolean;
  apex: TelemetryPacket | undefined;
}

function startBrake(state: EventState, brakeOn: boolean, p: TelemetryPacket, start: number, events: LapEvent[]) {
  if (!brakeOn) return;
  if (state.braking) return;
  if (state.awaitingThrottle) return;
  events.push(lapEvent("brake", p, start));
  state.awaitingThrottle = true;
  state.apex = p;
}

function updateApex(state: EventState, p: TelemetryPacket) {
  if (!state.awaitingThrottle) return;
  const apex = state.apex;
  if (apex && p.Speed < apex.Speed) state.apex = p;
}

const throttleComplete = (brakeOn: boolean, p: TelemetryPacket) => !brakeOn && p.Accel >= FULL_THROTTLE;

function finishThrottle(state: EventState, brakeOn: boolean, p: TelemetryPacket, start: number, events: LapEvent[]) {
  if (!state.awaitingThrottle) return;
  if (!throttleComplete(brakeOn, p)) return;
  if (state.apex) events.push(lapEvent("apex", state.apex, start));
  events.push(lapEvent("throttle", p, start));
  state.awaitingThrottle = false;
  state.apex = undefined;
}

function lapEvents(packets: readonly TelemetryPacket[], start: number) {
  const events: LapEvent[] = [];
  const state: EventState = { braking: false, awaitingThrottle: false, apex: undefined };
  for (const p of packets) {
    if (!Number.isFinite(r1(p.DistanceTraveled - start))) continue;
    const brakeOn = p.Brake > BRAKE_ON;
    startBrake(state, brakeOn, p, start, events);
    state.braking = brakeOn;
    updateApex(state, p);
    finishThrottle(state, brakeOn, p, start, events);
  }
  return events;
}

function lapTrace(lap: LapWithTelemetry, basisLap: boolean): LapTrace {
  const packets = lap.telemetry;
  const start = lapStart(packets);
  const sampled = sampleLap(packets, start);
  return { id: lap.id, lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: lap.isValid, carId: lap.carId, basisLap, ...sampled, events: lapEvents(packets, start) };
}

function referenceLap(traces: readonly LapTrace[]) {
  const lengths = traces.map((trace) => trace.dist.at(-1) ?? 0);
  const longest = Math.max(...lengths);
  const complete = traces.filter((_, i) => lengths[i] >= 0.9 * longest);
  const valid = complete.filter((trace) => trace.isValid);
  return (valid.length ? valid : complete).reduce((best, trace) => (trace.lapTime < best.lapTime ? trace : best));
}

const isCornerStart = (events: readonly LapEvent[], i: number) => events[i].type === "brake" && events[i + 1].type === "apex" && events[i + 2].type === "throttle";

function lapAsApproach(trace: LapTrace) {
  const event = ({ x, z, v, at }: LapEvent) => ({ x, z, v, at });
  const corners = [];
  for (let i = 0; i + 2 < trace.events.length; i++) {
    if (!isCornerStart(trace.events, i)) continue;
    const [brake, apex, throttle] = trace.events.slice(i, i + 3);
    corners.push({ brake: event(brake), apex: event(apex), throttle: event(throttle) });
  }
  return {
    name: `Fastest lap ${trace.lapNumber} #${trace.id}`,
    description: "Recorded lap used as reference: no closed track edges to solve a line on",
    points: trace.path,
    along: trace.dist,
    speed: trace.speed,
    length: trace.dist.at(-1)!,
    lapTime: trace.lapTime,
    solveMs: 0,
    corners,
  };
}

function lapsOnlyTrack(label: string, reason: string, laps: readonly LapWithTelemetry[]) {
  const traces = laps.map((lap) => lapTrace(lap, false));
  const hasPositions = traces.some((trace) => trace.path.some((value) => value !== 0));
  const why = hasPositions ? reason : `${reason}, no world positions in telemetry; chart shows speed against lap distance`;
  console.log(`${label}: ${laps.length} laps, laps only (${why})`);
  return { hasPositions, limitsSource: `no solved lines (${why}); deltas are against the fastest complete recorded lap`, leftEdge: [], rightEdge: [], approaches: [lapAsApproach(referenceLap(traces))], laps: traces };
}

async function reportBasis(laps: readonly LapWithTelemetry[], gameId: LapWithTelemetry["gameId"], trackId: string, carId: string) {
  const [metadata, assignment] = await Promise.all([
    getLapMetaForProfileScope(gameId, carId, trackId),
    getTuneAssignment(gameId, carId, trackId),
  ]);
  const metadataById = new Map(metadata.map((lap) => [lap.id, lap]));
  const candidates: LapWithTelemetry[] = [];
  for (const lap of laps) {
    const meta = metadataById.get(lap.id);
    if (!meta) continue;
    candidates.push({
      ...lap,
      isValid: meta.isValid,
      classification: meta.classification,
      invalidReason: meta.invalidReason,
      tuneId: meta.tuneId,
      carSetup: meta.carSetup,
      experimentExcluded: meta.experimentExcluded,
      experimentExcludedSource: meta.experimentExcludedSource,
    });
  }
  return chooseBasisLaps(candidates, assignment?.tuneId ?? null);
}

function pointAlongLine(line: ReadyPersonalLine["line"], at: number) {
  const last = line.distance.length - 1;
  const clamped = Math.min(Math.max(at, line.distance[0]), line.distance[last]);
  let low = 0;
  let high = last;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (line.distance[mid] <= clamped) low = mid;
    else high = mid;
  }
  const span = line.distance[high] - line.distance[low];
  const t = span > 0 ? (clamped - line.distance[low]) / span : 0;
  const [x0, z0] = line.points[low];
  const [x1, z1] = line.points[high];
  const speed = line.speed[low] + (line.speed[high] - line.speed[low]) * t;
  return {
    x: r1(x0 + (x1 - x0) * t),
    z: r1(z0 + (z1 - z0) * t),
    v: r1(speed),
    at: r1(clamped),
  };
}

function personalLineApproach(personal: ReadyPersonalLine, solveMs: number): ApproachTrace {
  const line = personal.line;
  return {
    name: "Personal line",
    description: `App personal line (${personal.basis.scope ?? "car"} scope, exit-gain refined)`,
    points: line.points.flatMap(([x, z]) => [r1(x), r1(z)]),
    along: line.distance.map(r1),
    speed: line.speed.map(r1),
    length: r1(line.length),
    lapTime: personal.predictedLapTime,
    solveMs,
    corners: personal.corners.map((corner) => ({
      brake: { ...pointAlongLine(line, corner.brakeAt), v: r1(corner.entrySpeed) },
      apex: { ...pointAlongLine(line, corner.apexAt), v: r1(corner.apexSpeed) },
      throttle: pointAlongLine(line, corner.fullThrottleAt),
    })),
  };
}

async function solvedTrack(
  label: string,
  trackId: string,
  carId: string,
  laps: readonly LapWithTelemetry[],
  gameId: LapWithTelemetry["gameId"],
  boundary: TrackGeometry,
) {
  const basis = await reportBasis(laps, gameId, trackId, carId);
  const { limits, source } = trackLimits(gameId, boundary, basis.laps, basis.scope);
  const left = boundary.leftEdge;
  const right = boundary.rightEdge;
  const spacing = polylineLength(left) / 3 > 6000 ? 5 : 3;
  const approaches = RACING_LINE_APPROACHES.map((approach) => solveApproach(approach, left, right, spacing, limits));
  const buildInput = racingLineBuildInputFromLaps(gameId, trackId, basis.laps, lapSetHash(basis.laps, basis.scope), basis.scope);
  if (!("status" in buildInput)) {
    const started = performance.now();
    const personal = solveRacingLine(buildInput);
    if (personal.status === "ready") approaches.push(personalLineApproach(personal, Math.round(performance.now() - started)));
  }
  const basisIds = new Set(basis.laps.map((lap) => lap.id));
  console.log(`${label}: ${laps.length} laps, ${source}, ${approaches.map((a) => `${a.solveMs} ms`).join(" ")}`);
  return {
    hasPositions: true,
    limitsSource: `speeds from ${source}`,
    leftEdge: flat(left),
    rightEdge: flat(right),
    approaches,
    laps: laps.map((lap) => lapTrace(lap, basisIds.has(lap.id))),
  };
}

const trackBoundary = (gameId: LapWithTelemetry["gameId"], trackId: string) => tryGetServerGame(gameId)?.trackGeometry?.boundaries(trackId) ?? null;

async function trackBody(label: string, trackId: string, carId: string, laps: readonly LapWithTelemetry[], gameId: LapWithTelemetry["gameId"], boundary: TrackGeometry | null) {
  if (!boundary) return lapsOnlyTrack(label, "no track edges", laps);
  const gap = Math.hypot(boundary.leftEdge[0].x - boundary.leftEdge.at(-1)!.x, boundary.leftEdge[0].z - boundary.leftEdge.at(-1)!.z);
  if (gap > OPEN_ROUTE_GAP_METRES) return lapsOnlyTrack(label, `open route, ${gap.toFixed(0)} m gap`, laps);
  return solvedTrack(label, trackId, carId, laps, gameId, boundary);
}

function trackLabel(gameId: LapWithTelemetry["gameId"], trackId: string, carId?: string) {
  const game = tryGetGame(gameId);
  const shortName = game?.shortName ?? gameId;
  const trackName = game?.getTrackName(trackId) ?? trackId;
  const base = `${shortName} — ${trackName} (${trackId})`;
  return carId === undefined ? base : `${base} — ${carId}`;
}

async function buildTrack(gameId: LapWithTelemetry["gameId"], trackId: string, carId: string, showCar: boolean, laps: readonly LapWithTelemetry[]) {
  const label = `${gameId} / ${trackId} / ${carId}`;
  const boundary = trackBoundary(gameId, trackId);
  return { key: `${gameId}|${trackId}|${carId}`, label: trackLabel(gameId, trackId, showCar ? carId : undefined), ...(await trackBody(label, trackId, carId, laps, gameId, boundary)) };
}

export async function buildRacingLineReport(laps: readonly LapWithTelemetry[]): Promise<string> {
  const carIdsByTrack = new Map<string, Set<string>>();
  for (const lap of laps) {
    const trackKey = `${lap.gameId}|${lap.trackId}`;
    const carIds = carIdsByTrack.get(trackKey) ?? new Set<string>();
    carIds.add(lap.carId);
    carIdsByTrack.set(trackKey, carIds);
  }
  const groups = Map.groupBy(laps, (lap) => `${lap.gameId}|${lap.trackId}|${lap.carId}`);
  const tracks = [];
  for (const group of groups.values()) {
    const first = group[0];
    const trackId = String(first.trackId);
    const carId = String(first.carId);
    const showCar = (carIdsByTrack.get(`${first.gameId}|${first.trackId}`)?.size ?? 1) > 1;
    tracks.push(await buildTrack(first.gameId, trackId, carId, showCar, group));
  }
  const template = await Bun.file(resolve(import.meta.dir, "report.html")).text();
  const defaultReference = RACING_LINE_APPROACHES.indexOf(PERSONAL_LINE_APPROACH);
  const data = JSON.stringify({ generatedAt: new Date().toISOString(), defaultReference, tracks }).replaceAll("</", "<\\/");
  return template.replace("__REPORT_DATA__", data);
}
