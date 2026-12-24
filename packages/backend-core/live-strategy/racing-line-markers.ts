import type { GameId } from "@raceiq/shared/games/ids";
import type { InputMarkerReferenceState, SegmentResult, UpcomingMarker, BrakeMarker, ThrottleMarker, MarkerResult } from "@raceiq/shared/racing/live/input-markers";
import { cornerKey } from "@raceiq/shared/racing/tracks/keys";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { resolveLapSegments } from "../lap-analysis/insights";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import {
  BRAKE_ON,
  LineStationWalker,
  cornerGeometry,
  interpolateAtDistance,
  plannedElapsedFor,
  wrapDistance,
  type CornerGeometry,
  type ReadyRacingLine,
} from "../racing-line/compare";
import { getPersonalRacingLine, loadCachedReadyRacingLine } from "../racing-line/service";
import { waitForRacingLineBuild } from "../racing-line/worker";

export interface RacingLineReference {
  line: ReadyRacingLine;
  /** Track segment name by corner key. */
  segmentNames: ReadonlyMap<string, string>;
}

export type RacingLineLoader = (gameId: GameId, trackId: string, carId: string, routeId?: string | null) => Promise<RacingLineReference | null>;

export function segmentNamesByCornerKey(segments: readonly NamedSegment[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const segment of segments) {
    if (segment.type !== "corner" || segment.number === undefined) continue;
    names.set(cornerKey([segment.number, ...(segment.covers ?? [])]), segment.name);
  }
  return names;
}

/** Ready line for the current lap set, or null while it is missing or still building; a miss enqueues the build. */
async function buildableRacingLine(gameId: GameId, trackId: string, carId: string, routeId?: string | null): Promise<ReadyRacingLine | null> {
  const line = await getPersonalRacingLine(gameId, trackId, carId, routeId);
  if (line.status === "ready") return line;
  if (line.status !== "computing") return null;
  await waitForRacingLineBuild(gameId, trackId, carId, routeId);
  return loadCachedReadyRacingLine(gameId, trackId, carId, routeId);
}

/** Prefers the cached ready line, even one built from an older lap set; otherwise builds for the current laps. */
export const loadRacingLineReference: RacingLineLoader = async (gameId, trackId, carId, routeId) => {
  const cached = await loadCachedReadyRacingLine(gameId, trackId, carId, routeId);
  const line = cached ?? await buildableRacingLine(gameId, trackId, carId, routeId);
  if (!line) return null;
  const segments = routeId ? tryGetServerGame(gameId)?.trackGeometry?.routeSegments?.(trackId, routeId)?.segments : undefined;
  return { line, segmentNames: segmentNamesByCornerKey(segments ?? resolveLapSegments(gameId, trackId)) };
};

interface CornerLive {
  armed: boolean;
  active: boolean;
  valid: boolean;
  lastW: number;
  brakeTime: number | null;
  throttleTime: number | null;
  onsetW: number | null;
  releaseW: number | null;
}

function freshCorner(): CornerLive {
  return { armed: true, active: false, valid: false, lastW: 0, brakeTime: null, throttleTime: null, onsetW: null, releaseW: null };
}

function rearmedCorner(): CornerLive {
  return { ...freshCorner(), armed: false };
}

/** The live lap against one personal racing line: upcoming brake and throttle points, and the corner just left. */
export class LiveRacingLine {
  private readonly line: ReadyRacingLine;
  private readonly names: ReadonlyMap<string, string>;
  private readonly walker: LineStationWalker;
  private readonly geometry: CornerGeometry[];
  private readonly planned: (from: number, to: number) => number;
  private corners: CornerLive[];
  private lineDistanceM: number | null = null;
  private lastSegment: SegmentResult | null = null;
  private lastBrake: MarkerResult | null = null;
  private previousLapTimeS: number | null = null;
  private clockS = 0;

  constructor(reference: RacingLineReference) {
    this.line = reference.line;
    this.names = reference.segmentNames;
    this.walker = new LineStationWalker(this.line.line.points);
    this.geometry = this.line.corners.map((_, k) => cornerGeometry(this.line, k));
    this.planned = plannedElapsedFor(this.line);
    this.corners = this.line.corners.map(freshCorner);
  }

  startLap(): void {
    this.lastSegment = null;
    this.lastBrake = null;
  }

  feed(packet: TelemetryPacket): void {
    this.advanceClock(packet.CurrentLap);
    const projected = this.walker.project(packet.PositionX, packet.PositionZ);
    if (!Number.isFinite(projected.offset)) return;
    const s = this.line.line.distance[projected.station]!;
    this.lineDistanceM = s;
    const { length } = this.line.line;
    for (let k = 0; k < this.corners.length; k++) this.advanceCorner(k, wrapDistance(s, this.geometry[k]!.origin, length), packet);
  }

  /** `CurrentLap` restarts at the line; corners spanning it need time that keeps counting. */
  private advanceClock(lapTimeS: number): void {
    if (!Number.isFinite(lapTimeS)) return;
    if (this.previousLapTimeS !== null) {
      if (lapTimeS < this.previousLapTimeS) this.startLap();
      this.clockS += lapTimeS >= this.previousLapTimeS ? lapTimeS - this.previousLapTimeS : lapTimeS;
    }
    this.previousLapTimeS = lapTimeS;
  }

  private advanceCorner(k: number, w: number, packet: TelemetryPacket): void {
    const geometry = this.geometry[k]!;
    const state = this.corners[k]!;
    if (w > geometry.end) {
      if (state.active) {
        this.finish(k, state);
        this.corners[k] = rearmedCorner();
      } else if (!state.armed && w >= (geometry.end + this.line.line.length) / 2) {
        state.armed = true;
      }
      return;
    }
    if (!state.active) {
      if (!state.armed) return;
      state.active = true;
      state.valid = w <= geometry.brakeW;
    }
    if (!state.valid) return;
    state.lastW = w;
    if (state.brakeTime === null && w >= geometry.brakeW) state.brakeTime = this.clockS;
    if (state.brakeTime !== null && state.throttleTime === null && w >= geometry.throttleW) state.throttleTime = this.clockS;
    const braking = packet.Brake > BRAKE_ON;
    if (state.onsetW === null) {
      if (braking && w <= geometry.apexW) {
        state.onsetW = w;
      }
    } else if (state.releaseW === null && !braking) {
      state.releaseW = w;
    }
  }

  private finish(k: number, state: CornerLive): void {
    if (!state.valid || state.brakeTime === null || state.throttleTime === null || state.throttleTime <= state.brakeTime) return;
    const target = this.line.corners[k]!;
    const geometry = this.geometry[k]!;
    const timeS = state.throttleTime - state.brakeTime;
    const braked = state.onsetW !== null;
    const brakeDistanceM = braked ? Math.max(0, (state.releaseW ?? state.lastW) - state.onsetW!) : null;
    this.lastSegment = {
      cornerIndex: target.index,
      segmentKey: target.segmentKey,
      label: (target.segmentKey ? this.names.get(target.segmentKey) : undefined) ?? `T${target.index}`,
      timeS,
      deltaTimeS: timeS - this.planned(target.brakeAt, target.fullThrottleAt),
      brakeDeltaM: braked ? state.onsetW! - geometry.brakeW : null,
      brakeDistanceM,
      deltaBrakeDistanceM: brakeDistanceM === null ? null : brakeDistanceM - (geometry.apexW - geometry.brakeW),
    };
    this.lastBrake = braked ? { deltaM: state.onsetW! - geometry.brakeW } : null;
  }

  state(): InputMarkerReferenceState {
    return {
      lapTimeS: this.line.predictedLapTime,
      nextBrake: this.nextBrake(),
      nextThrottle: this.nextThrottle(),
      lastBrake: this.lastBrake,
      lastThrottle: null,
      lastSegment: this.lastSegment,
    };
  }

  private nextIndex(pointOf: (k: number) => number): { k: number; distanceToM: number } | null {
    const s = this.lineDistanceM;
    if (s === null || this.line.corners.length === 0) return null;
    const { length } = this.line.line;
    let best = { k: 0, distanceToM: Infinity };
    for (let k = 0; k < this.line.corners.length; k++) {
      const distanceToM = wrapDistance(pointOf(k), s, length);
      if (distanceToM < best.distanceToM) best = { k, distanceToM };
    }
    return best;
  }

  private nextBrake(): UpcomingMarker<BrakeMarker> | null {
    const next = this.nextIndex((k) => this.line.corners[k]!.brakeAt);
    if (!next) return null;
    const target = this.line.corners[next.k]!;
    return {
      distanceToM: next.distanceToM,
      marker: { lapDistanceM: target.brakeAt, entrySpeedMps: target.entrySpeed, minSpeedMps: target.apexSpeed },
    };
  }

  private nextThrottle(): UpcomingMarker<ThrottleMarker> | null {
    const next = this.nextIndex((k) => this.line.corners[k]!.fullThrottleAt);
    if (!next) return null;
    const target = this.line.corners[next.k]!;
    return {
      distanceToM: next.distanceToM,
      marker: {
        lapDistanceM: target.fullThrottleAt,
        pickupSpeedMps: interpolateAtDistance(this.line.line.distance, this.line.line.speed, target.fullThrottleAt),
        minSpeedMps: target.apexSpeed,
      },
    };
  }
}
