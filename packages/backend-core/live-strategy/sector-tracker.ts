/**
 * Server-side sector timing tracker.
 *
 * Computes live sector splits from the telemetry packet stream using
 * distance-fraction sector boundaries. Broadcast via WebSocket so the
 * client just renders numbers.
 */
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LiveSectorData } from "@raceiq/shared/racing/live/types";
import { getGame } from "@raceiq/shared/games/registry";
import type { GameAdapter } from "@raceiq/shared/games/types";
import { pitLaneState } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { resolveTrack } from "../tracks/info";
import {
  interpolateMonotonic,
  sectorFromDistanceFraction,
} from "./tracker-math";

interface SectorBounds {
  starts: number[];
  trackLength: number;
}

/** Lap distance and track length for games whose telemetry reports them directly. */
function reportedLapPosition(packet: TelemetryPacket): { lapDistanceM: number; trackLengthM: number } | null {
  const ams2 = packet.ams2;
  if (ams2 && Number.isFinite(ams2.trackLengthM) && ams2.trackLengthM > 0 && Number.isFinite(ams2.lapDistanceM)) {
    return { lapDistanceM: ams2.lapDistanceM, trackLengthM: ams2.trackLengthM };
  }
  const iracing = packet.iracing;
  if (iracing && Number.isFinite(iracing.trackLengthM) && iracing.trackLengthM > 0 && Number.isFinite(iracing.lapDistancePct)) {
    return { lapDistanceM: iracing.lapDistancePct * iracing.trackLengthM, trackLengthM: iracing.trackLengthM };
  }
  return null;
}

/** Reference lap distance-time curve for interpolation-based delta. */
interface ReferenceLap {
  distances: Float64Array; // per-lap distance (meters from lap start)
  times: Float64Array;     // elapsed time at each distance point
  lapTime: number;
}

export class SectorTracker {
  private bounds: SectorBounds | null = null;
  private sectorCount = 3;

  // Running state
  private lapDistStart = 0;
  private lapDistTotal = 0;
  private currentSector = 0;
  private sectorStartTime = 0;
  private joinedDuringSector = false;
  private currentTimes: number[] = [0, 0, 0];
  private bestTimes: number[] = [Infinity, Infinity, Infinity];
  private lastTimes: number[] = [0, 0, 0];
  private lastLap = 0;
  private bestLapTime = Infinity;
  private lastLapTime = 0;
  private initialized = false;
  private prevCurrentLap = 0;
  private refLap: ReferenceLap | null = null;
  private lastRefLap: ReferenceLap | null = null;
  private lapTouchedPitLane = false;
  private currentTrackIdentity: string | null = null;
  private currentCarIdentity: string | null = null;
  private currentGameId: GameId | null = null;
  private currentGame: GameAdapter | null = null;

  /** Reset for a new session — loads sector boundaries and track length. */
  async reset(trackIdentity: string, gameId: GameId, carIdentity: string): Promise<void> {
    this.bounds = null;
    this.sectorCount = 3;
    this.lapDistStart = 0;
    this.lapDistTotal = 0;
    this.resetLapProgress(0);
    this.bestTimes = [Infinity, Infinity, Infinity];
    this.lastTimes = [0, 0, 0];
    this.lastLap = 0;
    this.bestLapTime = Infinity;
    this.lastLapTime = 0;
    this.initialized = false;
    this.prevCurrentLap = 0;
    this.refLap = null;
    this.lastRefLap = null;
    this.currentTrackIdentity = trackIdentity;
    this.currentCarIdentity = carIdentity;
    this.currentGameId = gameId;
    this.currentGame = getGame(gameId);

    // Games with native sector metadata provide their authoritative layout on
    // telemetry frames. Wait for it rather than inventing equal thirds.
    if (this.currentGame.nativeSectors) return;

    // Sector boundaries: this game's curated pair, else bundled, else thirds.
    const track = resolveTrack(gameId, trackIdentity);
    const sectors = track.sectors;

    if (!sectors?.s1End || !sectors?.s2End) return;

    // Compute track length from outline
    let trackLength = 0;
    const outline = track.outline;
    if (outline && outline.length > 1) {
      for (let i = 1; i < outline.length; i++) {
        const dx = outline[i].x - outline[i - 1].x;
        const dz = outline[i].z - outline[i - 1].z;
        trackLength += Math.sqrt(dx * dx + dz * dz);
      }
    }

    this.bounds = {
      starts: [0, sectors.s1End, sectors.s2End],
      trackLength,
    };
    if (trackLength > 0) this.lapDistTotal = trackLength;

    console.log(`[Sectors] Loaded for track ${trackIdentity} (${gameId}): s1=${sectors.s1End}, s2=${sectors.s2End}, length=${trackLength.toFixed(0)}m, seeded best=${this.bestLapTime === Infinity ? "none" : this.bestLapTime.toFixed(3)}`);
  }

  /** Process a packet. Returns sector data or null if no sector bounds loaded. */
  feed(packet: TelemetryPacket): LiveSectorData | null {
    const nativeLayout = this.currentGame?.getNativeSectorLayout?.(packet);
    if (this.currentGame?.nativeSectors) {
      const starts = nativeLayout?.starts;
      if (
        starts &&
        starts.length >= 2 &&
        Number.isFinite(starts[0]) &&
        starts[0] >= 0 &&
        starts[0] < 1e-6
      ) {
        const trackLength = nativeLayout?.trackLengthM ?? 0;
        this.setNativeSectorLayout(starts, trackLength);
        if (this.lapDistTotal <= 0 && trackLength > 0) {
          this.lapDistTotal = trackLength;
        }
      }
    } else if (
      this.currentGameId === "lmu" &&
      this.lapDistTotal <= 0 &&
      packet.lmu?.trackLengthM !== undefined &&
      packet.lmu.trackLengthM > 0
    ) {
      // LMU identities are string-based, so no ordinal-backed track metadata
      // is available here. Use authoritative telemetry length and thirds until
      // native sector boundaries become available.
      this.bounds = {
        starts: [0, 1 / 3, 2 / 3],
        trackLength: packet.lmu.trackLengthM,
      };
      this.lapDistTotal = packet.lmu.trackLengthM;
    }

    const reported = reportedLapPosition(packet);
    if (reported) {
      // Telemetry-reported length beats an outline that may not exist yet.
      // Preserve curated boundaries; the fallback remains derived thirds.
      this.bounds = { starts: this.bounds?.starts ?? [0, 1 / 3, 2 / 3], trackLength: reported.trackLengthM };
      this.lapDistTotal = reported.trackLengthM;
    }

    if (!this.bounds) return null;

    // Initialize from first packet
    if (!this.initialized) {
      this.initialized = true;
      this.lapDistStart = reported ? packet.DistanceTraveled - reported.lapDistanceM : packet.DistanceTraveled;
      this.lastLap = packet.LapNumber;
      this.sectorStartTime = 0;
      this.prevCurrentLap = packet.CurrentLap;
      if (reported && this.lapDistTotal > 0) {
        this.currentSector = sectorFromDistanceFraction(this.bounds.starts, (packet.DistanceTraveled - this.lapDistStart) / this.lapDistTotal);
        this.joinedDuringSector = this.currentSector > 0;
        if (this.joinedDuringSector) this.sectorStartTime = packet.CurrentLap;
      }
    }

    // Handle backward distance jump (demo loop / teleport)
    if (packet.DistanceTraveled < this.lapDistStart - 100) {
      this.lapDistStart = reported ? packet.DistanceTraveled - reported.lapDistanceM : packet.DistanceTraveled;
      this.resetLapProgress(packet.CurrentLap);
    }

    // Detect lap boundary via CurrentLap timer reset (covers Forza time-trial,
    // final lap, and LapNumber 0→1 where the LapNumber check alone is skipped).
    const currentLapReset = this.prevCurrentLap > 5 && packet.CurrentLap < 1;
    this.prevCurrentLap = packet.CurrentLap;

    // Lap boundary: LapNumber increment (any, including 0→1) OR CurrentLap reset
    if (packet.LapNumber > this.lastLap || currentLapReset) {
      const hasCompletedSectors =
        this.currentTimes
          .slice(0, this.sectorCount - 1)
          .every((time) => time > 0);
      if (hasCompletedSectors) {
        this.lastTimes = [...this.currentTimes];
        const completedTime = this.currentTimes
          .slice(0, this.sectorCount - 1)
          .reduce((sum, time) => sum + time, 0);
        this.lastTimes[this.sectorCount - 1] = Math.max(
          0,
          packet.LastLap - completedTime,
        );
        // bestTimes only updated from clean pace laps (via recordLap / updateRefLap / seeding)
      }

      if (packet.LastLap > 0) {
        this.lastLapTime = packet.LastLap;
        // bestLapTime is only updated from clean pace laps (via recordLap / updateRefLap / seeding)
      }

      // Refine track length from actual completed distance.
      // For ACC/AC Evo: guard against pit laps — their short completedDist would
      // corrupt lapDistTotal and make sector fractions fire too early on the
      // following lap (e.g. S3 before turn 2 on the outlap).
      // An authoritative telemetry length must survive a source attaching
      // mid-lap, when the first completedDist may be only a lap fragment.
      const completedDist = packet.DistanceTraveled - this.lapDistStart;
      const minPlausibleLap = this.currentGameId === "acc" && this.bounds ? this.bounds.trackLength * 0.5 : 100;
      if (!this.currentGame?.authoritativeTrackLength && completedDist > minPlausibleLap) {
        this.lapDistTotal = completedDist;
      }

      this.lapDistStart = reported ? packet.DistanceTraveled - reported.lapDistanceM : packet.DistanceTraveled;
      this.resetLapProgress(0);
    }
    this.lastLap = packet.LapNumber;

    // Sector boundary detection.
    // ACC: use the game's own currentSectorIndex (track-position-based, accurate from any lap start).
    // Other games: fall back to distance-fraction against lapDistTotal.
    if (this.currentGameId === "acc" && packet.acc?.currentSectorIndex !== undefined) {
      this.advanceSector(packet.acc.currentSectorIndex, packet.CurrentLap);
    } else {
      // Native sector starts are fractions and their telemetry supplies the
      // matching lap fraction directly. Other games derive it from distance.
      const frac = this.currentGame?.nativeSectors
        ? nativeLayout?.lapFraction
        : this.lapDistTotal > 0
          ? (packet.DistanceTraveled - this.lapDistStart) / this.lapDistTotal
          : undefined;

      const expectedSector = frac === undefined
        ? this.currentSector
        : sectorFromDistanceFraction(this.bounds.starts, frac);

      this.advanceSector(expectedSector, packet.CurrentLap);
    }

    const nativeSplits = this.currentGame?.getNativeSectorSplits?.(packet);
    if (nativeSplits) this.applyNativeSplits(nativeSplits, packet.CurrentLap);

    // Current sector running time
    const currentSectorTime = this.joinedDuringSector ? 0 : packet.CurrentLap - this.sectorStartTime;

    // Estimated lap time via interpolation against best lap's distance-time curve.
    // delta = liveTime - refTimeAtSameDistance; estimated = bestLapTime + delta
    let estimatedLap = 0;
    let deltaToBest = 0;
    const reference = this.refLap ?? this.lastRefLap;
    if (pitLaneState(packet) === true) this.lapTouchedPitLane = true;
    if (reference && !this.lapTouchedPitLane && packet.CurrentLap > 0) {
      const lapDist = packet.DistanceTraveled - this.lapDistStart;
      if (lapDist > 0) {
        const refTime = interpolateMonotonic(
          reference.times,
          reference.distances,
          lapDist,
        );
        if (refTime !== null && refTime >= 0) {
          deltaToBest = packet.CurrentLap - refTime;
          estimatedLap = reference.lapTime + deltaToBest;
        }
      }
    }

    const deltaToLast = estimatedLap > 0 && this.lastLapTime > 0
      ? estimatedLap - this.lastLapTime
      : 0;
    const referenceLapTime = this.refLap
      ? this.bestLapTime
      : this.lastRefLap?.lapTime ?? this.bestLapTime;

    return {
      sectorCount: this.sectorCount,
      currentSector: this.currentSector,
      currentSectorTime,
      currentTimes: [...this.currentTimes],
      lastTimes: [...this.lastTimes],
      bestTimes: this.bestTimes.map(t => t === Infinity ? 0 : t),
      lastLapTime: this.lastLapTime,
      bestLapTime: referenceLapTime === Infinity ? 0 : referenceLapTime,
      estimatedLap,
      deltaToBest,
      deltaToLast,
      deltaReference: this.refLap ? "best" : this.lastRefLap ? "last" : "best",
    };
  }

  /** Build a reference lap structure from packet data. */
  private buildRefLapFromPackets(packets: TelemetryPacket[], lapTime: number): ReferenceLap {
    const first = packets[0];
    const lapDistStart = this.currentGameId === "ams2" && Number.isFinite(first.ams2?.lapDistanceM)
      ? first.DistanceTraveled - first.ams2!.lapDistanceM
      : first.DistanceTraveled;
    const distances = new Float64Array(packets.length);
    const times = new Float64Array(packets.length);

    for (let i = 0; i < packets.length; i++) {
      distances[i] = packets[i].DistanceTraveled - lapDistStart;
      times[i] = packets[i].CurrentLap;
    }
    return { distances, times, lapTime };
  }

  private resetLapProgress(sectorStartTime: number): void {
    this.currentSector = 0;
    this.joinedDuringSector = false;
    this.sectorStartTime = sectorStartTime;
    this.currentTimes = Array(this.sectorCount).fill(0);
    this.lapTouchedPitLane = false;
  }

  private advanceSector(nextSector: number, currentLapTime: number): void {
    if (nextSector <= this.currentSector) return;

    if (!this.joinedDuringSector) this.currentTimes[this.currentSector] = currentLapTime - this.sectorStartTime;
    this.joinedDuringSector = false;
    this.sectorStartTime = currentLapTime;
    this.currentSector = nextSector;
  }

  /** Game-reported splits replace clock-derived ones; a split must fit inside the running lap so stale values from the previous lap are ignored. */
  private applyNativeSplits(splits: readonly (number | undefined)[], currentLapTime: number): void {
    let elapsed = 0;
    for (let index = 0; index < this.sectorCount - 1; index++) {
      const split = splits[index];
      if (split === undefined || !Number.isFinite(split) || split <= 0) {
        if (index < this.currentSector && this.currentTimes[index] > 0) {
          elapsed += this.currentTimes[index];
          continue;
        }
        return;
      }
      if (elapsed + split > currentLapTime) return;
      elapsed += split;
      this.currentTimes[index] = split;
      if (this.currentSector <= index) this.currentSector = index + 1;
      if (this.currentSector === index + 1) {
        this.sectorStartTime = elapsed;
        this.joinedDuringSector = false;
      }
    }
  }

  private setNativeSectorLayout(
    starts: readonly number[],
    trackLength: number,
  ): void {
    const changed =
      !this.bounds ||
      this.bounds.starts.length !== starts.length ||
      starts.some((start, index) => start !== this.bounds!.starts[index]);
    const resolvedTrackLength =
      trackLength > 0 ? trackLength : (this.bounds?.trackLength ?? 0);
    this.bounds = { starts: [...starts], trackLength: resolvedTrackLength };
    if (!changed) return;

    this.sectorCount = starts.length;
    this.resetLapProgress(this.sectorStartTime);
    this.lastTimes = Array(this.sectorCount).fill(0);
    this.bestTimes = Array(this.sectorCount).fill(Infinity);
  }

  /** Update the clean best reference lap and bests from a just-completed pace lap. */
  updateRefLap(
    packets: TelemetryPacket[],
    lapTime: number,
    sectors?: number[] | null,
  ): void {
    if (lapTime < this.bestLapTime) this.bestLapTime = lapTime;
    if (sectors) {
      if (this.currentGame?.nativeSectors) {
        this.lastTimes = [...sectors];
        this.lastLapTime = lapTime;
      }
      for (let index = 0; index < sectors.length; index++) {
        const time = sectors[index];
        if (time > 0 && time < (this.bestTimes[index] ?? Infinity)) {
          this.bestTimes[index] = time;
        }
      }
    }
    if (this.refLap && lapTime >= this.refLap.lapTime) return;
    this.refLap = this.buildRefLapFromPackets(packets, lapTime);
  }

  /** Record every completed lap; only a clean pace lap replaces the best clean reference. */
  recordLap(
    packets: TelemetryPacket[],
    lapTime: number,
    sectors?: number[] | null,
    clean = false,
  ): void {
    if (lapTime <= 0) return;
    this.lastLapTime = lapTime;
    if (packets.length > 0) this.lastRefLap = this.buildRefLapFromPackets(packets, lapTime);
    if (sectors && this.currentGame?.nativeSectors) this.lastTimes = [...sectors];
    if (!clean) return;
    this.updateRefLap(packets, lapTime, sectors);
  }

  /** Initialize tracker state for testing (bypasses async reset/DB). */
  _initForTest(opts: { s1End: number; s2End: number; trackLength: number }): void {
    this.bounds = {
      starts: [0, opts.s1End, opts.s2End],
      trackLength: opts.trackLength,
    };
    this.lapDistTotal = opts.trackLength;
    this.initialized = false;
  }

  /** Expose track length to telemetry consumers. */
  getTrackLength(): number {
    return this.bounds?.trackLength ?? 0;
  }

  /** Expose lap distance start for PitTracker curve interpolation. */
  getLapDistStart(): number {
    return this.lapDistStart;
  }

  getDebugState(): Record<string, unknown> {
    return {
      bounds: this.bounds,
      sectorCount: this.sectorCount,
      lapDistStart: this.lapDistStart,
      lapDistTotal: this.lapDistTotal,
      currentSector: this.currentSector,
      sectorStartTime: this.sectorStartTime,
      currentTimes: this.currentTimes,
      bestTimes: this.bestTimes,
      lastTimes: this.lastTimes,
      lastLap: this.lastLap,
      bestLapTime: this.bestLapTime,
      lastLapTime: this.lastLapTime,
      initialized: this.initialized,
      prevCurrentLap: this.prevCurrentLap,
      refLapLength: this.refLap?.distances.length ?? 0,
      refLapTime: this.refLap?.lapTime ?? null,
      lastRefLapTime: this.lastRefLap?.lapTime ?? null,
      currentTrackId: this.currentTrackIdentity,
      currentCarId: this.currentCarIdentity,
    };
  }
}
