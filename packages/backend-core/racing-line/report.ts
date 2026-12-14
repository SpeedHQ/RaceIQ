import { resolve } from "node:path";
import { frameDt } from "@raceiq/analysis-core/racing/analysis/laps/frame-time";
import { envelopeInsufficiency, envelopeLimits, fitGripEnvelope } from "@raceiq/analysis-core/racing/analysis/laps/grip-envelope";
import { fittingMask, wheelsOutside } from "@raceiq/analysis-core/racing/analysis/laps/track-excursions";
import type { LapWithTelemetry } from "@raceiq/backend-core/db/lap-read-queries";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import { tryGetGame } from "@raceiq/shared/games/registry";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { cornerTargets, GT3_LIMITS, minimumCurvatureLine, speedProfile, type VehicleLimits } from "@raceiq/shared/racing/tracks/racing-line";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { PERSONAL_LINE_APPROACH, RACING_LINE_APPROACHES, type RacingLineApproach } from "./approaches";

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

function trackLimits(laps: readonly LapWithTelemetry[], gameId: LapWithTelemetry["gameId"], corridor: Parameters<typeof wheelsOutside>[1]) {
  const inputs = laps.map((lap) => ({ packets: lap.telemetry, exclude: fittingMask(wheelsOutside(lap.telemetry, corridor), frameDt(lap.telemetry)) }));
  const envelope = fitGripEnvelope(inputs, gameId);
  const limits = envelopeInsufficiency(envelope) ? undefined : envelopeLimits(envelope);
  return limits ? { limits, source: "personal grip envelope" } : { limits: GT3_LIMITS, source: "GT3 limits (not enough lap data for an envelope)" };
}

function solveApproach(approach: RacingLineApproach, left: Point[], right: Point[], spacing: number, limits: VehicleLimits) {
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
  /** Flat x, z pairs sampled every 2 m and at every pedal-phase change. */
  path: number[];
  /** Per path point: 0 partial throttle or coast, 1 braking, 2 full throttle. */
  phase: number[];
  /** Per path point: lap distance in metres and speed in m/s. */
  dist: number[];
  speed: number[];
  events: LapEvent[];
}

function lapTrace(lap: LapWithTelemetry): LapTrace {
  const packets = lap.telemetry;
  const path: number[] = [], phase: number[] = [], dist: number[] = [], speed: number[] = [];
  const events: LapEvent[] = [];
  const phaseOf = (p: TelemetryPacket) => (p.Brake > BRAKE_ON ? 1 : p.Accel >= FULL_THROTTLE ? 2 : 0);
  const start = packets.find((p) => Number.isFinite(p.DistanceTraveled))?.DistanceTraveled ?? 0;
  const lapDistance = (p: TelemetryPacket) => r1(p.DistanceTraveled - start);
  const event = (type: LapEvent["type"], p: TelemetryPacket): LapEvent => ({ type, x: r1(p.PositionX), z: r1(p.PositionZ), v: r1(p.Speed), at: lapDistance(p) });
  let lastAt = -Infinity, lastPhase = -1;
  let braking = false, awaitingThrottle = false, apex: TelemetryPacket | undefined;
  for (let i = 0; i < packets.length; i++) {
    const p = packets[i];
    const current = phaseOf(p);
    const at = lapDistance(p);
    if (!Number.isFinite(at)) continue;
    if (current !== lastPhase || at - lastAt >= LAP_SAMPLE_METRES) {
      path.push(r1(p.PositionX), r1(p.PositionZ));
      phase.push(current);
      dist.push(at);
      speed.push(r1(p.Speed));
      lastAt = at; lastPhase = current;
    }
    const brakeOn = p.Brake > BRAKE_ON;
    if (brakeOn && !braking && !awaitingThrottle) {
      events.push(event("brake", p));
      awaitingThrottle = true;
      apex = p;
    }
    braking = brakeOn;
    if (awaitingThrottle) {
      if (apex && p.Speed < apex.Speed) apex = p;
      if (!brakeOn && p.Accel >= FULL_THROTTLE) {
        if (apex) events.push(event("apex", apex));
        events.push(event("throttle", p));
        awaitingThrottle = false;
        apex = undefined;
      }
    }
  }
  return { id: lap.id, lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: lap.isValid, carId: lap.carId, path, phase, dist, speed, events };
}

function referenceLap(traces: readonly LapTrace[]) {
  const lengths = traces.map((trace) => trace.dist.at(-1) ?? 0);
  const longest = Math.max(...lengths);
  const complete = traces.filter((_, i) => lengths[i] >= 0.9 * longest);
  const valid = complete.filter((trace) => trace.isValid);
  return (valid.length ? valid : complete).reduce((best, trace) => (trace.lapTime < best.lapTime ? trace : best));
}

function lapAsApproach(trace: LapTrace) {
  const event = ({ x, z, v, at }: LapEvent) => ({ x, z, v, at });
  const corners = [];
  for (let i = 0; i + 2 < trace.events.length; i++) {
    const [brake, apex, throttle] = trace.events.slice(i, i + 3);
    if (brake.type === "brake" && apex.type === "apex" && throttle.type === "throttle") corners.push({ brake: event(brake), apex: event(apex), throttle: event(throttle) });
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
  const traces = laps.map(lapTrace);
  const hasPositions = traces.some((trace) => trace.path.some((value) => value !== 0));
  const why = hasPositions ? reason : `${reason}, no world positions in telemetry; chart shows speed against lap distance`;
  console.log(`${label}: ${laps.length} laps, laps only (${why})`);
  return { hasPositions, limitsSource: `no solved lines (${why}); deltas are against the fastest complete recorded lap`, leftEdge: [], rightEdge: [], approaches: [lapAsApproach(referenceLap(traces))], laps: traces };
}

function solvedTrack(label: string, laps: readonly LapWithTelemetry[], gameId: LapWithTelemetry["gameId"], left: Point[], right: Point[], pitLane: Point[] | null) {
  const { limits, source } = trackLimits(laps, gameId, { leftEdge: left, rightEdge: right, pitLane });
  const spacing = polylineLength(left) / 3 > 6000 ? 5 : 3;
  const approaches = RACING_LINE_APPROACHES.map((approach) => solveApproach(approach, left, right, spacing, limits));
  console.log(`${label}: ${laps.length} laps, ${source}, ${approaches.map((a) => `${a.solveMs} ms`).join(" ")}`);
  return { hasPositions: true, limitsSource: `speeds from ${source}`, leftEdge: flat(left), rightEdge: flat(right), approaches, laps: laps.map(lapTrace) };
}

function buildTrack(gameId: LapWithTelemetry["gameId"], trackId: string, laps: readonly LapWithTelemetry[]) {
  const label = `${gameId} / ${trackId}`;
  const boundary = tryGetServerGame(gameId)?.trackGeometry?.boundaries(trackId);
  const gap = boundary ? Math.hypot(boundary.leftEdge[0].x - boundary.leftEdge.at(-1)!.x, boundary.leftEdge[0].z - boundary.leftEdge.at(-1)!.z) : 0;
  const body = !boundary
    ? lapsOnlyTrack(label, "no track edges", laps)
    : gap > OPEN_ROUTE_GAP_METRES
      ? lapsOnlyTrack(label, `open route, ${gap.toFixed(0)} m gap`, laps)
      : solvedTrack(label, laps, gameId, boundary.leftEdge, boundary.rightEdge, boundary.pitLane);
  const game = tryGetGame(gameId);
  return { key: `${gameId}|${trackId}`, label: `${game?.shortName ?? gameId} — ${game?.getTrackName(trackId) ?? trackId} (${trackId})`, ...body };
}

export async function buildRacingLineReport(laps: readonly LapWithTelemetry[]): Promise<string> {
  const groups = Map.groupBy(laps, (lap) => `${lap.gameId}|${lap.trackId}`);
  const tracks = [];
  for (const group of groups.values()) tracks.push(buildTrack(group[0].gameId, String(group[0].trackId), group));
  const template = await Bun.file(resolve(import.meta.dir, "report.html")).text();
  const defaultReference = RACING_LINE_APPROACHES.indexOf(PERSONAL_LINE_APPROACH);
  const data = JSON.stringify({ generatedAt: new Date().toISOString(), defaultReference, tracks }).replaceAll("</", "<\\/");
  return template.replace("__REPORT_DATA__", data);
}
