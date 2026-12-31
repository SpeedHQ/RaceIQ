import type { Stats } from "node:fs";
import { access, stat } from "node:fs/promises";
import { join } from "node:path";
import { createHash, type Hash } from "node:crypto";
import { getTrackLengthMeters } from "@raceiq/backend-core/tracks/info";
import type { GameId } from "@raceiq/shared/games/ids";
import { TrackConditionsAccumulator, type TrackConditions } from "../ai/track-conditions";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import { dashboardTrackIdentity } from "@raceiq/shared/racing/sessions/dashboard";
import { client, readClient } from "@raceiq/db";
import {
  DASHBOARD_PROCESSOR_VERSION,
  prepareDashboardPublicationCandidate,
  publishDashboardSession,
  type DashboardCaptureFacts,
  type DashboardPublicationCandidate,
  type DashboardPublicationHooks,
} from "../db/dashboard-summary-queries";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { PARSER_BOOTSTRAP_VERSION, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { iterateImportedPackets, iterateSessionCaptureRecordsFromSource, type SessionCaptureSource } from "./source-loader";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { checksum } from "@raceiq/shared/platform/runtime/checksum";
import { hasTerminalMigrationCaptureFailure } from "./classification-migration";
import { captureRevisionWithPackState, requeueCapturesOfInstalledPacks, requeueIfPackArrived } from "./missing-pack-length";

const USES_SESSION_CLOCK: Partial<Record<GameId, true>> = { "fm-2023": true, "f1-2025": true, iracing: true, lmu: true };
const BATCH_SIZE = 25;
const checkpointYield = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
type SessionInfo = { raw_file: string | null; source: string | null; game_id: string; car_id: string | null; track_id: string | null; capture_format_version: number | null };


function unavailableCapture(candidate: DashboardPublicationCandidate): DashboardCaptureFacts {
  return { sourceRevision: candidate.sourceRevision, captureRevision: "missing", duration: { status: "unavailable", elapsedSeconds: null }, sectorLayout: null, weather: { status: "unavailable", revision: null, conditions: null }, trackLengthMeters: null, sourceSectorStarts: null };
}

export type ObservedDashboardCaptureFacts = Omit<DashboardCaptureFacts, "sourceRevision">;

/** Publish facts gathered during the authoritative packet-processing pass. */
export async function publishObservedDashboardCaptureFacts(
  sessionId: number,
  facts: ObservedDashboardCaptureFacts,
): Promise<boolean> {
  const candidate = await prepareDashboardPublicationCandidate(sessionId);
  if (!candidate || candidate.deleted || !candidate.captureDirty) return false;
  return publishCaptureFacts(candidate, { ...facts, sourceRevision: candidate.sourceRevision });
}

async function publishCaptureFacts(candidate: DashboardPublicationCandidate, facts: DashboardCaptureFacts, hooks: DashboardPublicationHooks = {}): Promise<boolean> {
  const published = await publishDashboardSession(candidate, facts, {}, hooks);
  if (published && candidate.session) await requeueIfPackArrived(facts.captureRevision, candidate.session.game_id as GameId, hooks.signal);
  return published;
}
function persistedTrackConditions(value: unknown): value is TrackConditions {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  const numeric = (key: string): boolean => typeof row[key] === "number" && Number.isFinite(row[key]);
  const range = (key: string): boolean => {
    const item = row[key];
    if (item === null) return true;
    if (typeof item !== "object" || item === null) return false;
    const stats = item as Record<string, unknown>;
    return ["min", "max", "avg"].every((name) => typeof stats[name] === "number" && Number.isFinite(stats[name]));
  };
  return numeric("frames") && numeric("rainIntensity") && typeof row.wet === "boolean"
    && typeof row.trackGripStatus === "string" && numeric("windSpeedKmh") && numeric("windDirectionDeg")
    && range("airTempC") && range("roadTempC")
    && (row.startingGrip === null || typeof row.startingGrip === "string")
    && (row.staticWeather === null || typeof row.staticWeather === "boolean");
}

function persistedStarts(value: unknown): number[] | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every((start) => typeof start === "number" && Number.isFinite(start))
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
}

/** Re-anchor unchanged persisted capture evidence after a lossless file lifecycle mutation. */
export async function republishPersistedDashboardCaptureFacts(sessionIds: readonly number[]): Promise<boolean> {
  for (const sessionId of sessionIds) {
    const candidate = await prepareDashboardPublicationCandidate(sessionId);
    if (!candidate || !candidate.captureDirty || candidate.deleted || !candidate.session || !candidate.session.raw_file
      || candidate.sourceRevision !== candidate.publishedRevision + 1) return false;
    const result = await readClient.execute({ sql: "SELECT * FROM dashboard_session_summaries WHERE session_id=?", args: [sessionId] });
    const row = result.rows[0];
    if (!row) return false;
    const durationStatus = row.duration_status === "available" || row.duration_status === "unavailable" ? row.duration_status : null;
    const sectorStatus = row.sector_status === "available" || row.sector_status === "unavailable" ? row.sector_status : null;
    const weatherStatus = row.weather_status === "available" || row.weather_status === "unavailable" ? row.weather_status : null;
    if (Number(row.source_revision) !== candidate.publishedRevision
      || typeof row.capture_revision !== "string" || !row.capture_revision
      || !durationStatus || !sectorStatus || !weatherStatus) return false;
    const starts = persistedStarts(row.source_sector_starts_json);
    if (starts === undefined) return false;
    const conditionsJson = row.weather_conditions_json;
    let conditions: TrackConditions | null = null;
    if (weatherStatus === "available") {
      if (typeof conditionsJson !== "string") return false;
      let parsed: unknown;
      try {
        parsed = JSON.parse(conditionsJson);
      } catch {
        return false;
      }
      if (!persistedTrackConditions(parsed)) return false;
      conditions = parsed;
    } else if (conditionsJson !== null) return false;
    const sectorLayout = sectorStatus === "available"
      ? typeof row.sector_layout_key === "string" && Number(row.sector_count) > 0 && starts !== null
        && starts.length === Number(row.sector_count)
        ? { status: "available" as const, key: row.sector_layout_key, sectorCount: Number(row.sector_count), starts }
        : null
      : null;
    if (sectorStatus === "available" && sectorLayout === null) return false;
    const elapsedSeconds = durationStatus === "available" ? Number(row.elapsed_seconds) : null;
    if (elapsedSeconds !== null && (!Number.isFinite(elapsedSeconds) || elapsedSeconds < 0)) return false;
    const trackLength = row.track_length_meters === null ? null : Number(row.track_length_meters);
    if (trackLength !== null && (!Number.isFinite(trackLength) || trackLength <= 0)) return false;
    const evidence: DashboardCaptureFacts = {
      sourceRevision: candidate.sourceRevision,
      captureRevision: row.capture_revision,
      duration: { status: durationStatus, elapsedSeconds },
      sectorLayout,
      weather: {
        status: weatherStatus,
        revision: typeof row.weather_revision === "string" ? row.weather_revision : null,
        conditions,
      },
      trackLengthMeters: trackLength,
      sourceSectorStarts: starts,
    };
    if (!await publishDashboardSession(candidate, evidence)) return false;
  }
  return true;
}

type ClockDomain = "utc" | "simulator";
interface NativeSectorLayout { starts: number[]; trackLengthM?: number }

/** Adds up recorded time per segment. One missing or backwards reading makes the whole duration unavailable. */
class SessionClock {
  private elapsedSeconds = 0;
  private known = true;
  private hasTiming = false;
  private domain: ClockDomain | null = null;
  private min = Infinity;
  private max = -Infinity;
  private last = -Infinity;

  add(value: number, domain: ClockDomain): void {
    if (!Number.isFinite(value) || (this.domain !== null && this.domain !== domain) || value < this.last) {
      this.known = false;
      return;
    }
    this.hasTiming = true;
    this.domain = domain;
    this.last = value;
    this.min = Math.min(this.min, value);
    this.max = Math.max(this.max, value);
  }

  markUnknown(): void {
    this.known = false;
  }

  finishSegment(): void {
    if (this.min !== Infinity) this.elapsedSeconds += (this.max - this.min) / (this.domain === "utc" ? 1000 : 1);
    this.domain = null;
    this.min = Infinity;
    this.max = -Infinity;
    this.last = -Infinity;
  }

  duration(): DashboardCaptureFacts["duration"] {
    return this.known && this.hasTiming
      ? { status: "available", elapsedSeconds: this.elapsedSeconds }
      : { status: "unavailable", elapsedSeconds: null };
  }
}

function isLapFraction(start: number): boolean {
  return Number.isFinite(start) && start >= 0 && start < 1;
}

function readNativeSectorLayout(game: ServerGameAdapter, packet: TelemetryPacket): NativeSectorLayout | null {
  if (!game.nativeSectors || !game.getNativeSectorLayout) return null;
  const found = game.getNativeSectorLayout(packet);
  if (!found || found.starts.length < 2 || found.starts.length > 16 || !found.starts.every(isLapFraction)) return null;
  return { starts: [...found.starts], trackLengthM: found.trackLengthM };
}

/** Collects the dashboard facts of a session from its packets. */
class CapturePacketFacts {
  readonly clock = new SessionClock();
  readonly weather = new TrackConditionsAccumulator();
  layout: NativeSectorLayout | null = null;
  reportedTrackLengthM: number | null = null;
  private readonly game: ServerGameAdapter;
  private readonly gameId: GameId;
  private readonly usesSessionClock: boolean;

  constructor(game: ServerGameAdapter, gameId: GameId) {
    this.game = game;
    this.gameId = gameId;
    this.usesSessionClock = USES_SESSION_CLOCK[gameId] === true;
  }

  observe(packet: TelemetryPacket, frameTimeMs?: number): void {
    this.observeTime(packet, frameTimeMs);
    this.weather.add(packet);
    if (!this.layout) this.layout = readNativeSectorLayout(this.game, packet);
    if (this.reportedTrackLengthM === null && (packet.iracing?.trackLengthM ?? 0) > 0) this.reportedTrackLengthM = packet.iracing!.trackLengthM;
  }

  private observeTime(packet: TelemetryPacket, frameTimeMs: number | undefined): void {
    if (frameTimeMs !== undefined) {
      this.clock.add(frameTimeMs, "utc");
      return;
    }
    if (!this.usesSessionClock) {
      this.clock.markUnknown();
      return;
    }
    const useUtc = this.gameId === "lmu" && Number.isFinite(packet.TimestampMS) && packet.TimestampMS >= 0;
    const value = useUtc ? packet.TimestampMS : packet.CurrentRaceTime;
    if (value >= 0) this.clock.add(value, useUtc ? "utc" : "simulator");
    else this.clock.markUnknown();
  }
}

/** Feeds the capture fingerprint; frames enter as a 64-bit content hash, because SHA-256 over every frame byte dominated large captures. */
function hashCaptureRecord(hasher: Hash, frameHash: Buffer, record: SessionCaptureRecord): void {
  hasher.update(record.kind);
  if (record.kind === "frame") {
    frameHash.writeBigUInt64LE(checksum(record.frame));
    hasher.update(frameHash);
    hasher.update(String(record.frameTimeMs ?? ""));
  } else if (record.kind === "parser-bootstrap") {
    hasher.update(record.gameId);
    hasher.update(String(record.formatVersion));
    hasher.update(record.payload);
  }
}

function restoreDashboardParser(game: ServerGameAdapter, gameId: GameId, state: unknown, record: Extract<SessionCaptureRecord, { kind: "parser-bootstrap" }>): unknown {
  if (record.gameId !== gameId || record.formatVersion !== PARSER_BOOTSTRAP_VERSION) {
    throw new Error("Parser bootstrap does not match dashboard source");
  }
  if (!game.restoreParserCheckpoint) {
    throw new Error(`Parser checkpoint restore unavailable for ${gameId}`);
  }
  return game.restoreParserCheckpoint(state, record.payload);
}

/** Original IBT recordings are packet-index sources, not BIN frame streams. */
async function readImportedPackets(source: SessionCaptureSource, size: number, facts: CapturePacketFacts, hasher: Hash): Promise<void> {
  hasher.update(`ibt:${size}`);
  for await (const packet of iterateImportedPackets(source)) {
    hasher.update(String(packet.CurrentRaceTime));
    facts.observe(packet);
  }
}

async function readCaptureRecords(source: SessionCaptureSource, game: ServerGameAdapter, facts: CapturePacketFacts, hasher: Hash): Promise<void> {
  const frameHash = Buffer.alloc(8);
  let parserState = game.createParserState();
  for await (const record of iterateSessionCaptureRecordsFromSource(source, { strict: true, allowLegacyFullFrames: true })) {
    hashCaptureRecord(hasher, frameHash, record);
    if (record.kind === "segment-boundary") {
      facts.clock.finishSegment();
      parserState = game.createParserState();
    } else if (record.kind === "parser-bootstrap") {
      parserState = restoreDashboardParser(game, source.gameId, parserState, record);
    } else if (record.kind === "frame") {
      const packet = game.tryParse(record.frame, parserState);
      if (packet) facts.observe(packet, record.frameTimeMs);
    }
  }
}

function describeSectorLayout(layout: NativeSectorLayout | null, gameId: GameId, trackId: string | null): DashboardCaptureFacts["sectorLayout"] {
  if (!layout) return null;
  const { starts } = layout;
  return { status: "available", key: `${dashboardTrackIdentity(gameId, trackId)}:${starts.join(",")}`, sectorCount: starts.length, starts };
}

function describeWeather(conditions: TrackConditions | null): DashboardCaptureFacts["weather"] {
  if (!conditions) return { status: "unavailable", revision: null, conditions };
  return { status: "available", revision: createHash("sha256").update(JSON.stringify(conditions)).digest("hex"), conditions };
}

function captureSourceOf(session: SessionInfo, rawFile: string): SessionCaptureSource {
  return { rawFile, source: session.source, gameId: session.game_id as GameId, carId: session.car_id ?? "", trackId: session.track_id ?? "", captureFormatVersion: session.capture_format_version };
}

function readCaptureStat(rawFile: string): Promise<Stats | null> {
  return stat(rawFile).catch(() => null);
}

function isSameCapture(before: Stats, after: Stats | null): boolean {
  return after !== null && after.size === before.size && after.mtimeMs === before.mtimeMs;
}

/** Declared length of the track, or null when neither the game nor the catalogue knows it. */
function captureTrackLength({ layout, reportedTrackLengthM }: CapturePacketFacts, { gameId, trackId }: SessionCaptureSource): number | null {
  const length = layout?.trackLengthM ?? reportedTrackLengthM ?? getTrackLengthMeters(gameId, trackId);
  return Number.isFinite(length) && length! > 0 ? length! : null;
}

async function readCaptureFacts(candidate: DashboardPublicationCandidate): Promise<DashboardCaptureFacts> {
  const session = candidate.session as SessionInfo | null;
  if (!session?.raw_file) return unavailableCapture(candidate);
  const source = captureSourceOf(session, session.raw_file);
  const initialStat = await readCaptureStat(source.rawFile);
  if (!initialStat) return unavailableCapture(candidate);
  const game = getServerGame(source.gameId);
  const facts = new CapturePacketFacts(game, source.gameId);
  const hasher = createHash("sha256");
  try {
    if (source.rawFile.toLowerCase().endsWith(".ibt")) await readImportedPackets(source, initialStat.size, facts, hasher);
    else await readCaptureRecords(source, game, facts, hasher);
  } catch (error) {
    if (await hasTerminalMigrationCaptureFailure(candidate.sessionId)) return unavailableCapture(candidate);
    throw error;
  }
  facts.clock.finishSegment();
  if (!isSameCapture(initialStat, await readCaptureStat(source.rawFile))) throw new Error("Capture changed during dashboard processing");
  const trackLengthMeters = captureTrackLength(facts, source);
  return {
    sourceRevision: candidate.sourceRevision,
    captureRevision: captureRevisionWithPackState(`${hasher.digest("hex")}:${DASHBOARD_PROCESSOR_VERSION}`, source.gameId, trackLengthMeters),
    duration: facts.clock.duration(),
    sectorLayout: describeSectorLayout(facts.layout, source.gameId, session.track_id),
    weather: describeWeather(facts.weather.result()),
    trackLengthMeters,
    sourceSectorStarts: facts.layout?.starts ?? null,
  };
}

async function selectNextSession(lastSessionId: number): Promise<number | null> {
  const result = await readClient.execute({ sql: `SELECT s.id FROM sessions s LEFT JOIN dashboard_summary_state st ON st.session_id=s.id
    LEFT JOIN dashboard_session_summaries p ON p.session_id=s.id
    WHERE s.ownership='mine' AND s.id>? AND (st.session_id IS NULL OR ((st.processor_version!=? OR st.metadata_dirty=1 OR (st.capture_dirty=1 AND st.capture_ready=1) OR p.session_id IS NULL OR (st.published_revision!=st.source_revision AND (st.capture_dirty=0 OR st.capture_ready=1))) AND (st.next_retry_at IS NULL OR st.next_retry_at<=datetime('now'))))
    ORDER BY s.id LIMIT 1`, args: [lastSessionId, DASHBOARD_PROCESSOR_VERSION] });
  return result.rows.length ? Number((result.rows[0] as Record<string, unknown>).id) : null;
}

async function rememberBackfillCursor(id: number, signal?: AbortSignal): Promise<void> {
  await withDatabaseWrite(() => client.execute({ sql: `UPDATE dashboard_backfill_cursor SET last_session_id=?,updated_at=datetime('now') WHERE id=1`, args: [id] }), signal);
}

async function resetBackfillCursor(signal?: AbortSignal): Promise<void> {
  await withDatabaseWrite(() => client.execute({ sql: `UPDATE dashboard_backfill_cursor SET last_session_id=0,updated_at=datetime('now') WHERE id=1` }), signal);
}

export async function processDashboardSession(id: number, hooks: DashboardPublicationHooks = {}): Promise<boolean> {
  let candidate = await prepareDashboardPublicationCandidate(id);
  if (!candidate) return false;
  if (candidate.deleted || !candidate.session) return publishDashboardSession(candidate, undefined, {}, hooks);
  if (candidate.metadataDirty || candidate.publishedRevision !== candidate.sourceRevision) {
    if (!await publishDashboardSession(candidate, undefined, { metadataOnly: true }, hooks)) return false;
    candidate = await prepareDashboardPublicationCandidate(id);
    if (!candidate) return false;
  }
  if (!candidate.captureDirty || !candidate.captureReady) return true;
  const evidence = await readCaptureFacts(candidate);
  const afterRead = await prepareDashboardPublicationCandidate(id);
  if (!afterRead || afterRead.sourceRevision !== evidence.sourceRevision || !afterRead.captureReady
    || afterRead.publicationBaseline !== candidate.publicationBaseline) return false;
  return publishCaptureFacts(afterRead, evidence, hooks);
}

type DashboardCheckpointExecutor = Pick<typeof client, "execute">;

export async function markDashboardCaptureCheckpoint(
  sessionId: number,
  finalized = false,
  executor: DashboardCheckpointExecutor = client,
): Promise<void> {
  await withDatabaseWrite(() => executor.execute({ sql: `INSERT INTO dashboard_summary_state(session_id,source_revision,capture_dirty,metadata_dirty,capture_ready)
    SELECT s.id,1,1,0,? FROM sessions s
    WHERE s.ownership='mine' AND (s.id=? OR s.raw_file=(SELECT raw_file FROM sessions WHERE id=? AND raw_file IS NOT NULL))
    ON CONFLICT(session_id) DO UPDATE SET source_revision=source_revision+1,capture_dirty=1,capture_ready=excluded.capture_ready,updated_at=datetime('now')`,
    args: [finalized ? 1 : 0, sessionId, sessionId] }));
}
export async function releaseDashboardCaptureCheckpoint(sessionId: number): Promise<void> {
  await withDatabaseWrite(() => client.execute({ sql: `UPDATE dashboard_summary_state SET capture_ready=1,updated_at=datetime('now')
    WHERE session_id=? AND capture_dirty=1 AND deleted=0`, args: [sessionId] }));
}
async function recordProcessingFailure(sessionId: number, signal?: AbortSignal): Promise<void> {
  await withDatabaseWrite(() => client.execute({ sql: `UPDATE dashboard_summary_state SET retry_count=retry_count+1,
    next_retry_at=datetime('now','+' || MIN(300, (1 << MIN(retry_count, 8))) || ' seconds'),
    last_error_code='dashboard_processing_failed',updated_at=datetime('now') WHERE session_id=?`, args: [sessionId] }), signal);
}
async function waitForClassificationAggregateTestBarrier(signal: AbortSignal): Promise<void> {
  if (process.env.RACEIQ_E2E !== "1" ||
    process.env.RACEIQ_CLASSIFICATION_TEST_BARRIER !== "afterCommitBeforeAggregates") return;
  const dir = process.env.RACEIQ_CLASSIFICATION_TEST_BARRIER_DIR;
  if (!dir) return;
  while (!signal.aborted) {
    try {
      await access(join(dir, "afterCommitBeforeAggregates.release"));
      return;
    } catch {
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
  }
}

export interface DashboardProcessorHandle { stop(): Promise<void>; }

export function startDashboardProcessor(options: { signal?: AbortSignal; idleMs?: number; publicationHooks?: DashboardPublicationHooks } = {}): DashboardProcessorHandle {
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  let stopped = false;
  let stopPromise: Promise<void> | null = null;
  const wait = (milliseconds: number) => new Promise<void>((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const finish = () => { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener("abort", finish, { once: true });
  });
  const run = async () => {
    await requeueCapturesOfInstalledPacks(signal).catch((error) => { if (!signal.aborted) console.error("[DashboardProcessor] Could not requeue sessions of installed asset packs:", error); });
    const cursorRow = await readClient.execute({ sql: "SELECT last_session_id FROM dashboard_backfill_cursor WHERE id=1" });
    let cursor = Number((cursorRow.rows[0] as Record<string, unknown> | undefined)?.last_session_id ?? 0);
    let visited = 0;
    let workSessionId: number | null = null;
    while (!stopped && !signal.aborted) {
      await waitForClassificationAggregateTestBarrier(signal);
      try {
        let id = await selectNextSession(cursor);
        if (id === null) {
          if (cursor !== 0) { await resetBackfillCursor(signal); cursor = 0; visited = 0; }
          const queued = await readClient.execute({ sql: `SELECT session_id FROM dashboard_summary_state
            WHERE (metadata_dirty=1 OR (capture_dirty=1 AND capture_ready=1) OR (published_revision!=source_revision AND (capture_dirty=0 OR capture_ready=1)))
              AND (next_retry_at IS NULL OR next_retry_at<=datetime('now')) ORDER BY session_id LIMIT 1` });
          if (queued.rows.length) id = Number((queued.rows[0] as Record<string, unknown>).session_id);
          else { await wait(options.idleMs ?? 1000); continue; }
        }
        if (stopped || signal.aborted) break;
        workSessionId = id;
        cursor = id;
        await rememberBackfillCursor(id, signal);
        await processDashboardSession(id, { ...options.publicationHooks, signal });
        visited++;
        if (visited % BATCH_SIZE === 0) await checkpointYield();
      } catch (error) {
        if (stopped || signal.aborted) break;
        console.error("[DashboardProcessor] Session processing failed:", error);
        if (workSessionId !== null) {
          await recordProcessingFailure(workSessionId, signal).catch((recordError) => { if (!signal.aborted) console.error("[DashboardProcessor] Failed to persist retry state:", recordError); });
          workSessionId = null;
        }
        await wait(Math.min(30_000, 1000 * Math.max(1, visited)));
      }
    }
  };
  const done = run();
  return { stop() {
    if (stopPromise) return stopPromise;
    stopped = true;
    controller.abort();
    stopPromise = done;
    return stopPromise;
  } };
}
