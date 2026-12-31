import { createHash } from "node:crypto";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { getTrackLengthMeters } from "@raceiq/backend-core/tracks/info";
import { dashboardTrackIdentity } from "@raceiq/shared/racing/sessions/dashboard";
import { TrackConditionsAccumulator } from "../ai/track-conditions";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { ObservedDashboardCaptureFacts } from "./dashboard-processor";
import { classifyLapAttribution, type DriverAttributionStint } from "@raceiq/shared/driver-attribution";
import type { DashboardDurationAttribution } from "@raceiq/shared/dashboard-input";
import { captureRevisionWithPackState } from "./missing-pack-length";

const USES_SESSION_CLOCK: Partial<Record<GameId, true>> = { "fm-2023": true, "f1-2025": true, iracing: true, lmu: true };

type TimeDomain = "utc" | "simulator";

interface DashboardSourceAttributionObservation {
  sessionId: string;
  clockDomain: string;
  sourceTimeMs: number;
  stints: readonly DriverAttributionStint[];
}

interface DurationSample {
  value: number;
  domain: TimeDomain;
  sourceDomain: string | null;
  sourceSessionId: string | null;
  sourceTimeMs: number | null;
}

/** Scalar-only observation; retains no packet, frame, or lap arrays. */
export class DashboardCaptureObservation {
  private readonly weather = new TrackConditionsAccumulator();
  private packetCount = 0;
  private timingKnown = true;
  private hasTiming = false;
  private elapsedSeconds = 0;
  private segmentMin = Infinity;
  private segmentMax = -Infinity;
  private segmentDomain: TimeDomain | null = null;
  private timeSampleCount = 0;
  private previousDuration: DurationSample | null = null;
  private readonly attributedDuration: DashboardDurationAttribution = {
    selfSeconds: 0, otherSeconds: 0, unknownSeconds: 0, selfObserved: false, coverage: "unavailable",
  };
  private attributionGap = false;
  private otherObserved = false;
  private layout: { starts: number[]; trackLengthM?: number } | null = null;
  private reportedTrackLengthM: number | null = null;
  private readonly gameId: GameId;
  private readonly trackId: string | null;

  constructor(gameId: GameId, trackId: string | null) {
    this.gameId = gameId;
    this.trackId = trackId;
  }

  observe(packet: TelemetryPacket, frameTimeMs?: number, attribution?: DashboardSourceAttributionObservation): void {
    this.packetCount++;

    const adapter = getServerGame(this.gameId);
    const time = frameTimeMs ?? packet.extendedRaceIQ?.frameTimeMs;
    if (time !== undefined && Number.isFinite(time)) this.addTime(time, "utc", attribution);
    else if (USES_SESSION_CLOCK[this.gameId]) this.observeSessionClock(packet, attribution);
    else this.missingTime();

    this.weather.add(packet);
    if (!this.layout) this.observeSectorLayout(packet, adapter);
    if (this.reportedTrackLengthM === null && (packet.iracing?.trackLengthM ?? 0) > 0) this.reportedTrackLengthM = packet.iracing!.trackLengthM;
  }

  private observeSessionClock(packet: TelemetryPacket, attribution?: DashboardSourceAttributionObservation): void {
    const useUtc = this.gameId === "lmu" && Number.isFinite(packet.TimestampMS) && packet.TimestampMS > 0;
    const value = useUtc ? packet.TimestampMS
      : this.gameId === "lmu" ? packet.lmu?.elapsedTime : packet.CurrentRaceTime;
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) this.addTime(value, useUtc ? "utc" : "simulator", attribution);
    else this.missingTime();
  }

  private observeSectorLayout(packet: TelemetryPacket, adapter: ReturnType<typeof getServerGame>): void {
    if (!adapter.nativeSectors || !adapter.getNativeSectorLayout) return;
    const found = adapter.getNativeSectorLayout(packet);
    if (found && found.starts.length >= 2 && found.starts.length <= 16
      && found.starts.every((start) => Number.isFinite(start) && start >= 0 && start < 1)) {
      this.layout = { starts: [...found.starts], trackLengthM: found.trackLengthM };
    }
  }

  finishSegment(gap = true): void {
    if (this.segmentMin !== Infinity && this.segmentDomain !== null && this.timeSampleCount >= 2 && this.segmentMax > this.segmentMin) {
      this.elapsedSeconds += (this.segmentMax - this.segmentMin) / (this.segmentDomain === "utc" ? 1000 : 1);
      this.hasTiming = true;
    } else if (this.segmentMin !== Infinity) this.timingKnown = false;
    this.segmentMin = Infinity;
    this.segmentMax = -Infinity;
    this.segmentDomain = null;
    this.timeSampleCount = 0;
    this.previousDuration = null;
    if (gap && this.packetCount > 0) this.attributionGap = true;
  }

  toFacts(): ObservedDashboardCaptureFacts {
    this.finishSegment(false);
    if (this.packetCount === 0) this.timingKnown = false;
    const timed = this.timingKnown && this.hasTiming;
    const conditions = this.weather.result();
    const knownLength = this.layout?.trackLengthM ?? this.reportedTrackLengthM ?? getTrackLengthMeters(this.gameId, this.trackId ?? "");
    const trackLengthMeters = Number.isFinite(knownLength) && knownLength! > 0 ? knownLength! : null;
    const trackKey = dashboardTrackIdentity(this.gameId, this.trackId);
    const starts = this.layout?.starts ?? null;
    const weatherRevision = conditions ? createHash("sha256").update(JSON.stringify(conditions)).digest("hex") : null;
    return {
      captureRevision: captureRevisionWithPackState(`packet-pass:${this.packetCount}:${timed ? this.elapsedSeconds : "untimed"}`, this.gameId, trackLengthMeters),
      duration: {
        status: timed ? "available" : "unavailable",
        elapsedSeconds: timed ? this.elapsedSeconds : null,
        attribution: { ...this.attributedDuration, coverage: this.attributionCoverage() },
      },
      sectorLayout: starts ? {
        status: "available",
        key: `${trackKey}:${starts.join(",")}`,
        sectorCount: starts.length,
        starts,
      } : null,
      weather: { status: conditions ? "available" : "unavailable", revision: weatherRevision, conditions },
      trackLengthMeters,
      sourceSectorStarts: starts,
    };
  }

  private attributionCoverage(): DashboardDurationAttribution["coverage"] {
    if (!this.attributedDuration.selfObserved && !this.otherObserved) return "unavailable";
    return this.attributionGap ? "partial" : "complete";
  }

  private addTime(value: number, domain: TimeDomain, attribution?: DashboardSourceAttributionObservation): void {
    if (this.segmentDomain !== null && this.segmentDomain !== domain) this.timingKnown = false;
    if (this.segmentDomain === null) this.segmentDomain = domain;
    if (value < this.segmentMin) this.segmentMin = value;
    if (value > this.segmentMax) this.segmentMax = value;
    this.timeSampleCount++;
    const source = attribution && attribution.sessionId && attribution.clockDomain && Number.isFinite(attribution.sourceTimeMs)
      ? attribution : undefined;
    if (this.previousDuration) this.addDuration(this.previousDuration, value, domain, source);
    this.previousDuration = { value, domain, sourceDomain: source ? source.clockDomain : null,
      sourceSessionId: source ? source.sessionId : null, sourceTimeMs: source ? source.sourceTimeMs : null };
  }

  private addDuration(prior: DurationSample, value: number, domain: TimeDomain, source: DashboardSourceAttributionObservation | undefined): void {
    if (prior.domain !== domain || value < prior.value) {
      this.attributionGap = true;
      this.timingKnown = false;
      return;
    }
    const seconds = (value - prior.value) / (domain === "utc" ? 1000 : 1);
    const owner = source ? this.intervalOwner(prior, source) : "Unknown";
    if (owner === "Self") {
      this.attributedDuration.selfSeconds += seconds;
      this.attributedDuration.selfObserved = true;
    } else if (owner === "Other") {
      this.attributedDuration.otherSeconds += seconds;
      this.otherObserved = true;
    } else {
      // A mixed source interval lacks an observed duration-clock swap boundary.
      this.attributedDuration.unknownSeconds += seconds;
      this.attributionGap = true;
    }
  }

  private intervalOwner(prior: DurationSample, source: DashboardSourceAttributionObservation): ReturnType<typeof classifyLapAttribution> {
    const startMs = prior.sourceTimeMs;
    if (prior.sourceDomain !== source.clockDomain || prior.sourceSessionId !== source.sessionId || startMs === null) return "Unknown";
    const attributable = source.stints.every((stint) => stint.startMs >= source.sourceTimeMs
      || stint.endMs !== null && stint.endMs <= startMs
      || stint.gameId === this.gameId && stint.sessionId === source.sessionId);
    return attributable ? classifyLapAttribution(source.stints, startMs, source.sourceTimeMs, source.clockDomain) : "Unknown";
  }

  private missingTime(): void {
    this.timingKnown = false;
    this.attributionGap = true;
    this.previousDuration = null;
  }
}
