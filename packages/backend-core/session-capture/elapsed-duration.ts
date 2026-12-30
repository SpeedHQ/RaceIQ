import { stat } from "node:fs/promises";
import type { GameId } from "@raceiq/shared/games/ids";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { PARSER_BOOTSTRAP_VERSION, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { iterateImportedPackets, loadSessionSource, iterateSessionCaptureRecordsFromSource, type SessionCaptureSource } from "./source-loader";

type CachedDuration = { size: number; mtimeMs: number; elapsedSeconds: number | null };
const durationCache = new Map<string, CachedDuration>();
const MAX_CACHE_ENTRIES = 128;
const USES_SESSION_CLOCK: Partial<Record<GameId, true>> = {
  "fm-2023": true,
  "f1-2025": true,
  iracing: true,
  lmu: true,
};

/** Recover elapsed span from recorded UTC stamps or a game's reliable session clock. */
export async function getRecordedElapsedSeconds(source: SessionCaptureSource): Promise<number | null> {
  try {
    const info = await stat(source.rawFile);
    const cached = durationCache.get(source.rawFile);
    if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) return cached.elapsedSeconds;
    const elapsedSeconds = await measureElapsedSeconds(source).catch(() => null);
    durationCache.set(source.rawFile, { size: info.size, mtimeMs: info.mtimeMs, elapsedSeconds });
    while (durationCache.size > MAX_CACHE_ENTRIES) durationCache.delete(durationCache.keys().next().value!);
    return elapsedSeconds;
  } catch {
    return null;
  }
}

/** Returns null as soon as one frame has no usable time, because a partial span would be wrong. */
async function measureElapsedSeconds(source: SessionCaptureSource): Promise<number | null> {
  const elapsed = new ElapsedTime();
  return await addSourceTimes(source, elapsed) ? elapsed.finish() : null;
}

/** Sums the span of each capture segment; one segment never mixes clocks or runs backwards. */
class ElapsedTime {
  private domain: "utc" | "simulator" | null = null;
  private segmentMin = Infinity;
  private segmentMax = -Infinity;
  private segmentLast = -Infinity;
  private totalSeconds = 0;
  private hasTiming = false;

  /** Returns false when the time cannot belong to the current segment. */
  add(value: number, domain: "utc" | "simulator"): boolean {
    if (!Number.isFinite(value) || (this.domain !== null && this.domain !== domain) || value < this.segmentLast) return false;
    this.hasTiming = true;
    this.domain = domain;
    this.segmentLast = value;
    this.segmentMin = Math.min(this.segmentMin, value);
    this.segmentMax = Math.max(this.segmentMax, value);
    return true;
  }

  addRaceTime(seconds: number): boolean {
    return seconds >= 0 && this.add(seconds, "simulator");
  }

  finishSegment(): void {
    if (this.segmentMin !== Infinity) this.totalSeconds += (this.segmentMax - this.segmentMin) / (this.domain === "utc" ? 1000 : 1);
    this.segmentMin = Infinity;
    this.segmentMax = -Infinity;
    this.segmentLast = -Infinity;
    this.domain = null;
  }

  finish(): number | null {
    this.finishSegment();
    return this.hasTiming ? this.totalSeconds : null;
  }
}

/** Resolves to false when a frame has no usable time. */
function addSourceTimes(source: SessionCaptureSource, elapsed: ElapsedTime): Promise<boolean> {
  if (source.rawFile.toLowerCase().endsWith(".ibt")) return addImportedTimes(source, elapsed);
  if (source.rawFile.endsWith(".motec.zip")) return addMotecTimes(source, elapsed);
  return addCaptureTimes(source, elapsed);
}

async function addImportedTimes(source: SessionCaptureSource, elapsed: ElapsedTime): Promise<boolean> {
  for await (const packet of iterateImportedPackets(source)) {
    if (!elapsed.addRaceTime(packet.CurrentRaceTime)) return false;
  }
  return true;
}

async function addMotecTimes(source: SessionCaptureSource, elapsed: ElapsedTime): Promise<boolean> {
  // ACC MoTeC converter derives CurrentRaceTime from sample index × sample interval.
  if (source.gameId !== "acc") return false;
  const loaded = await loadSessionSource(source);
  if (loaded.kind !== "packets") return false;
  for (const packet of loaded.packets) {
    if (!elapsed.addRaceTime(packet.CurrentRaceTime)) return false;
  }
  return true;
}

async function addCaptureTimes(source: SessionCaptureSource, elapsed: ElapsedTime): Promise<boolean> {
  const reader = new CaptureTimeReader(source.gameId, elapsed);
  for await (const record of iterateSessionCaptureRecordsFromSource(source)) {
    if (!reader.addRecord(record)) return false;
  }
  return true;
}

/** Reads recorded UTC stamps, and parses frames only for games whose session clock is reliable. */
class CaptureTimeReader {
  private readonly gameId: GameId;
  private readonly elapsed: ElapsedTime;
  private readonly clockGame: ServerGameAdapter | undefined;
  private parserState: unknown;
  private inContext = false;

  constructor(gameId: GameId, elapsed: ElapsedTime) {
    this.gameId = gameId;
    this.elapsed = elapsed;
    this.clockGame = USES_SESSION_CLOCK[gameId] === true ? tryGetServerGame(gameId) : undefined;
    this.resetParser();
  }

  /** Returns false when the record is a frame without a usable time. */
  addRecord(record: SessionCaptureRecord): boolean {
    switch (record.kind) {
      case "segment-boundary":
        this.elapsed.finishSegment();
        this.resetParser();
        return true;
      case "segment-context":
        this.inContext = true;
        return true;
      case "segment-context-end":
        this.inContext = false;
        return true;
      case "parser-bootstrap":
        this.restoreParser(record);
        return true;
      case "frame":
        return this.addFrame(record.frame, record.frameTimeMs);
      default:
        return true;
    }
  }

  private resetParser(): void {
    this.parserState = this.clockGame?.createParserState?.() ?? null;
  }

  private restoreParser(record: Extract<SessionCaptureRecord, { kind: "parser-bootstrap" }>): void {
    if (record.gameId !== this.gameId || record.formatVersion !== PARSER_BOOTSTRAP_VERSION || !this.clockGame?.restoreParserCheckpoint) {
      throw new Error("Parser bootstrap cannot restore elapsed-duration state");
    }
    this.parserState = this.clockGame.restoreParserCheckpoint(this.parserState, record.payload);
  }

  private addFrame(frame: Buffer, frameTimeMs: number | undefined): boolean {
    if (this.inContext) {
      this.clockGame?.tryParse(frame, this.parserState);
      return true;
    }
    if (frameTimeMs !== undefined) return this.elapsed.add(frameTimeMs, "utc");
    if (!this.clockGame) return false;
    const packet = this.clockGame.tryParse(frame, this.parserState);
    return !packet || this.addPacketTime(packet);
  }

  private addPacketTime(packet: TelemetryPacket): boolean {
    // LMU source frames embed acquisition UTC, unlike the recorder prefix.
    const hasAcquisitionTime = this.gameId === "lmu" && Number.isFinite(packet.TimestampMS) && packet.TimestampMS > 0;
    if (hasAcquisitionTime) return this.elapsed.add(packet.TimestampMS, "utc");
    const seconds = this.gameId === "lmu" ? packet.lmu?.elapsedTime : packet.CurrentRaceTime;
    return typeof seconds === "number" && this.elapsed.addRaceTime(seconds);
  }
}
