import { dirname, resolve } from "node:path";
import { and, eq, lt } from "drizzle-orm";
import { Schema } from "effect";
import { LiveArchiveMemberSchema, matchesNativeRecord, type ArchiveChunk, type Chunk } from "@raceiq/capture-splitting";
import { F1_HEADER_SIZE, F1_PACKET_IDS, parseF1Header } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { isIRacingSessionFrame } from "@raceiq/capture-formats/iracing/source-frame";
import { decodeLMUSourceFrame } from "@raceiq/capture-formats/lmu/source-frame";
import { LMU_TELEMETRY } from "@raceiq/capture-formats/lmu/layout";
import type { SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import { classifyLapAttribution, type CapturedDriverBinding, type DriverAttributionStint } from "@raceiq/shared/driver-attribution";
import { readDb } from "@raceiq/db";
import { laps, sessions, lapGuidReconciliation, liveCaptureMembers, originalActivitySourceLaps } from "@raceiq/db/schema";
import { getLocalAccountOwner } from "@raceiq/db/local-account-queries";
import { getLiveLapCaptureSnapshot } from "../db/live-capture-queries";
import { stintSchema } from "./portable-metadata";
import { iterateOriginalCapturePartRecords, iterateSessionCaptureRecordsFromSource, resolveLapCaptureArtifact, resolveLiveLapCaptureArtifact, type SessionCapturePart, type SessionCaptureSource } from "./source-loader";
import { recordedCaptureFrameClock, recordedCaptureClockAnchor } from "./frame-time";

export type OnlineLapSourceHoldReason = "source_unavailable" | "source_context_unavailable" | "source_identity_unavailable" |
  "driver_identity_required" | "lap_identity_conflict" | "lap_owner_conflict" | "unsupported_game" | "invalid_lap";

export class OnlineLapSourceError extends Error {
  readonly code: OnlineLapSourceHoldReason;
  constructor(code: OnlineLapSourceHoldReason) {
    super(code);
    this.name = "OnlineLapSourceError";
    this.code = code;
  }
}

/** Private worker input, never a renderer/read-model DTO. */
type OnlineSourceContextPart = SessionCapturePart;

/** One immutable published lap artifact; whole-activity completeness is a separate proof. */
export interface OnlineLapSource {
  readonly lapId: number;
  readonly sessionId: number;
  readonly gameId: GameId;
  readonly carId: string;
  readonly trackId: string;
  readonly lapGuid: string;
  readonly originalActivityId: string;
  readonly sourceRevision: string;
  readonly ownerUserId: string;
  readonly sourceKind: "native_capture" | "verified_portable";
  readonly frameClock: "capture_utc" | "unknown";
  readonly clockAnchor: { readonly frameTimeMs: number; readonly utcTimeMs: number } | null;
  readonly sourceClock: { readonly domain: string; readonly startMs: number; readonly endMs: number };
  readonly driverAttributionStints: readonly DriverAttributionStint[];
  readonly capturedBinding: CapturedDriverBinding;
  readonly lapNumber: number;
  readonly lapTime: number;
  readonly sectorTimes: readonly number[] | null;
  readonly totalTimeMs: number | null;
  readonly sectorTimesMs: readonly number[] | null;
  readonly recordedAt: string | null;
  readonly createdAt: string;
  readonly carSetup: string | null;
  readonly tuneId: number | null;
  readonly capture: SessionCaptureSource;
  readonly window: { readonly startByteOffset: number; readonly frameCount: number; readonly trailingContextFrameCount: number };
  readonly publicationIdentity: string;
  readonly contextParts: readonly OnlineSourceContextPart[];
}

type OnlineLapSourceResult = { readonly kind: "ready"; readonly source: OnlineLapSource } |
  { readonly kind: "held"; readonly reason: OnlineLapSourceHoldReason };
interface OnlineLapSourceRecord {
  readonly record: SessionCaptureRecord;
  readonly scope: "context" | "lap" | "trailing_context";
}

function sameBinding(a: CapturedDriverBinding, b: CapturedDriverBinding): boolean {
  // Captured revisions/confirmation may change without changing the native actor.
  // Keep every original snapshot in stints; resolve one real captured descriptor.
  return a.gameId === b.gameId && a.sourceKind === b.sourceKind && a.nativeIdentity === b.nativeIdentity;
}

type LapRow = typeof laps.$inferSelect;
type SessionRow = typeof sessions.$inferSelect;

/** A lap whose saved facts allow it to be sent; its recording has not been opened yet. */
interface EligibleLap {
  readonly lap: LapRow;
  readonly session: SessionRow;
  readonly gameId: GameId;
  readonly carId: string;
  readonly trackId: string;
  readonly lapGuid: string;
  readonly captureChunkId: string;
  readonly ownerUserId: string;
  readonly identity: SourceIdentity;
  readonly driver: DriverEvidence;
  readonly capturedBinding: CapturedDriverBinding;
}
type SourceIdentity = Pick<OnlineLapSource, "originalActivityId" | "sourceRevision" | "sourceKind">;
type DriverEvidence = Pick<OnlineLapSource, "sourceClock"> & { readonly stints: DriverAttributionStint[] };
type LapArtifact = Pick<OnlineLapSource, "capture" | "publicationIdentity" | "contextParts"> & { readonly chunk: Chunk | ArchiveChunk };

async function readLocalLapOwner(session: SessionRow): Promise<string | null> {
  const { ownerUserId } = session;
  if (session.ownership !== "mine" || session.source === "cloud-import" || session.cloudImportOrigin !== null ||
      !ownerUserId || ownerUserId !== await getLocalAccountOwner() ||
      (session.sourceAuthorUserId !== null && session.sourceAuthorUserId !== ownerUserId)) return null;
  return ownerUserId;
}

function isCompleteLap(lap: LapRow): boolean {
  return lap.isValid && Number.isFinite(lap.lapTime) && lap.lapTime > 0 && lap.invalidReason !== "incomplete";
}

function resolvedLapGuid({ lapGuid }: LapRow, identity: typeof lapGuidReconciliation.$inferSelect | null): string | null {
  if (!lapGuid || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(lapGuid) ||
      identity?.status !== "resolved" || identity.lapGuid?.toLowerCase() !== lapGuid.toLowerCase()) return null;
  return lapGuid;
}

async function readSourceIdentity(session: SessionRow, lapGuid: string): Promise<SourceIdentity | null> {
  const { originalActivityId, originalSourceRevision: sourceRevision } = session;
  if (!originalActivityId || !sourceRevision) return null;
  if (session.nativeCaptureOrigin) return { originalActivityId, sourceRevision, sourceKind: "native_capture" };
  const proof = await readDb.select().from(originalActivitySourceLaps)
    .where(eq(originalActivitySourceLaps.lapGuid, lapGuid.toLowerCase())).get();
  if (!proof || proof.ownerUserId !== session.ownerUserId ||
      proof.originalActivityId !== originalActivityId || proof.sourceRevision !== sourceRevision) return null;
  return { originalActivityId, sourceRevision, sourceKind: "verified_portable" };
}

function selfDriverEvidence(lap: LapRow): DriverEvidence | null {
  const parsed = stintSchema.array().safeParse(lap.driverAttributionStints);
  const { sourceClockDomain: domain, sourceLapStartMs: startMs, sourceLapEndMs: endMs } = lap;
  if (!parsed.success || !domain || startMs === null || endMs === null ||
      classifyLapAttribution(parsed.data, startMs, endMs, domain) !== "Self") return null;
  return { stints: parsed.data, sourceClock: { domain, startMs, endMs } };
}

function findCapturedBinding({ stints, sourceClock }: DriverEvidence, gameId: GameId): CapturedDriverBinding | "conflict" | undefined {
  let capturedBinding: CapturedDriverBinding | undefined;
  for (const stint of stints) {
    if (stint.startMs >= sourceClock.endMs || (stint.endMs !== null && stint.endMs <= sourceClock.startMs)) continue;
    if (!stint.bindingSnapshot || stint.bindingSnapshot.gameId !== gameId ||
        (capturedBinding && !sameBinding(capturedBinding, stint.bindingSnapshot))) return "conflict";
    capturedBinding = stint.bindingSnapshot;
  }
  return capturedBinding;
}

async function readEligibleLap(lapId: number): Promise<EligibleLap | OnlineLapSourceHoldReason> {
  const row = await readDb.select({ lap: laps, session: sessions, identity: lapGuidReconciliation }).from(laps)
    .innerJoin(sessions, eq(sessions.id, laps.sessionId))
    .leftJoin(lapGuidReconciliation, eq(lapGuidReconciliation.lapId, laps.id)).where(eq(laps.id, lapId)).get();
  if (!row) return "source_unavailable";
  const { lap, session } = row;
  const gameId = KNOWN_GAME_IDS.find((id) => id === session.gameId);
  if (!gameId || gameId === "fm-2023") return "unsupported_game";
  const ownerUserId = await readLocalLapOwner(session);
  if (!ownerUserId) return "lap_owner_conflict";
  if (!isCompleteLap(lap)) return "invalid_lap";
  const lapGuid = resolvedLapGuid(lap, row.identity);
  if (!lapGuid) return "lap_identity_conflict";
  const identity = await readSourceIdentity(session, lapGuid);
  if (!identity) return "source_identity_unavailable";
  const driver = selfDriverEvidence(lap);
  const capturedBinding = driver ? findCapturedBinding(driver, gameId) : "conflict";
  if (!driver || capturedBinding === "conflict") return "driver_identity_required";
  const { carId, trackId } = session;
  const { captureChunkId } = lap;
  if (!capturedBinding || !carId || !trackId || !captureChunkId) return "source_unavailable";
  return { lap, session, gameId, carId, trackId, lapGuid, captureChunkId, ownerUserId, identity, driver, capturedBinding };
}

function captureBase({ session, gameId, carId, trackId }: EligibleLap): Omit<SessionCaptureSource, "rawFile"> {
  return { source: session.source, gameId, carId, trackId, captureFormatVersion: session.captureFormatVersion };
}

async function readLiveLapArtifact(eligible: EligibleLap): Promise<LapArtifact | OnlineLapSourceHoldReason> {
  const base = captureBase(eligible);
  const live = await getLiveLapCaptureSnapshot(eligible.session.id, eligible.lap.id);
  if (!live) return "source_unavailable";
  const { path, artifact, chunk, publicationIdentity } = resolveLiveLapCaptureArtifact(live.archivePath, live.snapshot);
  const previous = await readDb.select({ descriptor: liveCaptureMembers.descriptor }).from(liveCaptureMembers)
    .where(and(eq(liveCaptureMembers.captureEpoch, live.snapshot.captureEpoch), lt(liveCaptureMembers.generation, live.snapshot.member.generation)))
    .orderBy(liveCaptureMembers.generation).all();
  const contextParts = previous.map(({ descriptor }): OnlineSourceContextPart => {
    const member = Schema.decodeSync(Schema.fromJsonString(LiveArchiveMemberSchema))(descriptor);
    const previousArtifact = resolveLiveLapCaptureArtifact(live.archivePath, { ...live.snapshot, member });
    return { capture: { ...base, rawFile: previousArtifact.path, artifact: previousArtifact.artifact }, chunk: previousArtifact.chunk };
  });
  return { capture: { ...base, rawFile: path, artifact }, chunk, publicationIdentity, contextParts };
}

type PublishedArtifact = Awaited<ReturnType<typeof resolveLapCaptureArtifact>>;

function publishedContextPart(base: Omit<SessionCaptureSource, "rawFile">, manifestPath: string, published: PublishedArtifact, chunk: Chunk | ArchiveChunk): OnlineSourceContextPart | null {
  const manifestSourceRevision = published.manifest.sourceRevision;
  if (published.manifest.version === 4 && "entryName" in chunk && published.artifact) {
    return { capture: { ...base, rawFile: published.path, artifact: { ...published.artifact, entryName: chunk.entryName } }, chunk, manifestPath, manifestSourceRevision };
  }
  if ("path" in chunk) return { capture: { ...base, rawFile: resolve(dirname(manifestPath), chunk.path) }, chunk, manifestPath, manifestSourceRevision };
  return null;
}

async function readPublishedLapArtifact(eligible: EligibleLap): Promise<LapArtifact | OnlineLapSourceHoldReason> {
  const { session, lap, gameId } = eligible;
  const manifestPath = session.captureManifestFile;
  if (!manifestPath || ![1, 2].includes(session.captureLayoutVersion ?? 0)) return "source_unavailable";
  const base = captureBase(eligible);
  const published = await resolveLapCaptureArtifact(manifestPath, eligible.captureChunkId, lap.id, {
    captureLayoutVersion: session.captureLayoutVersion, captureArchiveFile: session.captureArchiveFile, lapGuid: eligible.lapGuid,
  });
  if (published.manifest.gameId !== gameId) return "source_identity_unavailable";
  const { chunk, publicationIdentity } = published;
  const contextParts: OnlineSourceContextPart[] = [];
  for (const previous of published.manifest.chunks) {
    if (previous.id === chunk.id) break;
    const part = previous.sourceEnd > chunk.sourceStart ? null : publishedContextPart(base, manifestPath, published, previous);
    if (!part) return "source_context_unavailable";
    contextParts.push(part);
  }
  return { capture: { ...base, rawFile: published.path, ...(published.artifact ? { artifact: published.artifact } : {}) }, chunk, publicationIdentity, contextParts };
}

function matchesSourceClock(chunk: Chunk | ArchiveChunk, { domain, startMs, endMs }: OnlineLapSource["sourceClock"]): boolean {
  return (chunk.sourceClockDomain === undefined || chunk.sourceClockDomain === domain) &&
    (chunk.sourceLapStartMs === undefined || chunk.sourceLapStartMs === startMs) &&
    (chunk.sourceLapEndMs === undefined || chunk.sourceLapEndMs === endMs);
}

/** The frames the recording itself says belong to this lap; null when it describes another lap. */
function ownedLapWindow({ lapGuid, identity, driver }: EligibleLap, chunk: Chunk | ArchiveChunk): OnlineLapSource["window"] | null {
  if (chunk.lapGuid?.toLowerCase() !== lapGuid.toLowerCase() || chunk.originalActivityId !== identity.originalActivityId ||
      chunk.originalSourceRevision !== identity.sourceRevision || chunk.ownedFrameByteOffset === undefined ||
      chunk.ownedFrameCount === undefined || chunk.ownedFrameCount <= 0 || !matchesSourceClock(chunk, driver.sourceClock)) return null;
  return { startByteOffset: chunk.ownedFrameByteOffset, frameCount: chunk.ownedFrameCount, trailingContextFrameCount: chunk.trailingContextFrameCount ?? 0 };
}

function onlineLapSource(eligible: EligibleLap, artifact: LapArtifact, window: OnlineLapSource["window"]): OnlineLapSource {
  const { lap, session, identity, driver } = eligible;
  return {
    lapId: lap.id, sessionId: session.id,
    gameId: eligible.gameId, carId: eligible.carId, trackId: eligible.trackId,
    lapGuid: eligible.lapGuid.toLowerCase(), originalActivityId: identity.originalActivityId,
    sourceRevision: identity.sourceRevision, ownerUserId: eligible.ownerUserId, sourceKind: identity.sourceKind,
    frameClock: recordedCaptureFrameClock(session), clockAnchor: recordedCaptureClockAnchor(session.captureClockAnchorJson),
    sourceClock: driver.sourceClock, driverAttributionStints: driver.stints, capturedBinding: eligible.capturedBinding,
    lapNumber: lap.lapNumber, lapTime: lap.lapTime, sectorTimes: lap.sectorTimes,
    totalTimeMs: lap.totalTimeMs, sectorTimesMs: lap.sectorTimesMs, recordedAt: lap.recordedAt, createdAt: lap.createdAt,
    carSetup: lap.carSetup, tuneId: lap.tuneId, capture: artifact.capture, window,
    publicationIdentity: artifact.publicationIdentity, contextParts: artifact.contextParts,
  };
}

function held(reason: OnlineLapSourceHoldReason): OnlineLapSourceResult {
  return { kind: "held", reason };
}

/** Read one current eligible lap source. Missing artifacts remain a per-pass hold. */
export async function readOnlineLapSource(lapId: number): Promise<OnlineLapSourceResult> {
  const eligible = await readEligibleLap(lapId);
  if (typeof eligible === "string") return held(eligible);
  try {
    const artifact = eligible.session.captureLayoutVersion === 3 ? await readLiveLapArtifact(eligible) : await readPublishedLapArtifact(eligible);
    if (typeof artifact === "string") return held(artifact);
    const window = ownedLapWindow(eligible, artifact.chunk);
    return window ? { kind: "ready", source: onlineLapSource(eligible, artifact, window) } : held("source_identity_unavailable");
  } catch {
    // Filesystem and schema errors can contain private paths/actors; only a stable hold leaves this boundary.
    return held("source_unavailable");
  }
}

/**
 * Public codecs must omit opaque parser-bootstrap payloads and private binding snapshots.
 */
export async function* iterateOnlineLapSourceRecords(source: OnlineLapSource): AsyncGenerator<OnlineLapSourceRecord> {
  try {
    // One stage after another, so each record still passes through a single inner generator.
    const opening = await readLapOpening(source);
    yield* iterateOpeningContext(source, opening);
    const primer = createLapPrimer(source, opening.firstOwned);
    yield* iteratePrimingContext(source, primer);
    yield* iterateLapWindow(source, primer);
  } catch (error) {
    if (error instanceof OnlineLapSourceError) throw error;
    throw new OnlineLapSourceError("source_context_unavailable");
  }
}

type NativeFrame = Extract<SessionCaptureRecord, { kind: "frame" }>;

/** The last two native frames since the most recent segment boundary. */
interface NativeTail { readonly frames: NativeFrame[]; sawBoundary: boolean }

interface LapOpening {
  readonly firstOwned: NativeFrame;
  readonly clockAnchor: Extract<SessionCaptureRecord, { kind: "clock-anchor" }> | null;
  readonly lmuPrefix: NativeTail;
}

function keepNativeTail(tail: NativeTail, record: SessionCaptureRecord): void {
  if (record.kind === "segment-boundary") { tail.frames.length = 0; tail.sawBoundary = true; }
  if (record.kind === "frame") {
    tail.frames.push(record);
    if (tail.frames.length > 2) tail.frames.shift();
  }
}

async function readLapOpening(source: OnlineLapSource): Promise<LapOpening> {
  if (source.gameId === "fm-2023") throw new OnlineLapSourceError("unsupported_game");
  let firstOwned: NativeFrame | undefined;
  let clockAnchor: LapOpening["clockAnchor"] = null;
  const lmuPrefix: NativeTail = { frames: [], sawBoundary: false };
  for await (const record of iterateSessionCaptureRecordsFromSource(source.capture, { strict: true })) {
    if (record.kind === "clock-anchor") clockAnchor = record;
    if (record.offset === source.window.startByteOffset && record.kind === "frame") { firstOwned = record; break; }
    if (record.offset > source.window.startByteOffset) break;
    if (source.gameId === "lmu") keepNativeTail(lmuPrefix, record);
  }
  if (!firstOwned) throw new OnlineLapSourceError("source_context_unavailable");
  return { firstOwned, clockAnchor, lmuPrefix };
}

function assertSameClock(source: OnlineLapSource, captured: NonNullable<LapOpening["clockAnchor"]>): void {
  if ((source.clockAnchor && (source.clockAnchor.utcTimeMs - source.clockAnchor.frameTimeMs !== captured.utcTimeMs - captured.frameTimeMs))
    || (source.frameClock === "capture_utc" && captured.frameTimeMs !== captured.utcTimeMs)) throw new OnlineLapSourceError("source_identity_unavailable");
}

function decodeLmuPoll(record: NativeFrame) {
  const native = decodeLMUSourceFrame(record.frame);
  if (!native) throw new OnlineLapSourceError("source_context_unavailable");
  return native;
}

async function readLmuHistory(contextParts: readonly OnlineSourceContextPart[]): Promise<NativeFrame[]> {
  let history: NativeFrame[] = [];
  // Original member records exclude synthetic checkpoints and duplicated finish triggers.
  for (let index = contextParts.length - 1; index >= 0; index--) {
    const part: NativeTail = { frames: [], sawBoundary: false };
    for await (const record of iterateOriginalCapturePartRecords(contextParts[index]!)) keepNativeTail(part, record);
    history = [...part.frames, ...history].slice(-2);
    if (history.length === 2 || part.sawBoundary) break;
  }
  return history;
}

function historyEndsWithPrefix(history: readonly NativeFrame[], prefix: readonly NativeFrame[], length: number): boolean {
  for (let index = 0; index < length; index++) {
    if (!matchesNativeRecord(history[history.length - length + index]!, prefix[index]!)) return false;
  }
  return true;
}

/** The source clock starts at the owned sample; native lap start may precede it.
 * Keep the last real pre-start poll and intervening poll when they straddle boundary.
 */
function lmuContextAtLapStart(context: NativeFrame[], firstOwned: NativeFrame): NativeFrame[] {
  const last = context.at(-1);
  const native = last ? decodeLmuPoll(last) : null;
  const nativeLapStart = decodeLmuPoll(firstOwned).telemetry.readDoubleLE(LMU_TELEMETRY.lapStartElapsedTime);
  if (!Number.isFinite(nativeLapStart)) throw new OnlineLapSourceError("source_context_unavailable");
  if (!native) return context;
  if (native.telemetry.readDoubleLE(LMU_TELEMETRY.elapsedTime) <= nativeLapStart) return context.slice(-1);
  if (context.length > 1 && decodeLmuPoll(context[0]!).telemetry.readDoubleLE(LMU_TELEMETRY.elapsedTime) > nativeLapStart) return context.slice(-1);
  return context;
}

async function readLmuContext(source: OnlineLapSource, { firstOwned, lmuPrefix }: LapOpening): Promise<NativeFrame[]> {
  const prefix = lmuPrefix.frames;
  const history = lmuPrefix.sawBoundary ? [] : await readLmuHistory(source.contextParts);
  const latest = history.at(-1);
  if (latest) decodeLmuPoll(latest);
  for (const record of prefix) decodeLmuPoll(record);
  // Only an exact predecessor suffix/current-prefix match proves member overlap.
  let overlap = Math.min(history.length, prefix.length);
  while (overlap > 0 && !historyEndsWithPrefix(history, prefix, overlap)) overlap--;
  for (let index = overlap; index < prefix.length; index++) {
    history.push(prefix[index]!);
  }
  return lmuContextAtLapStart(history.slice(-2), firstOwned);
}

async function* iterateOpeningContext(source: OnlineLapSource, opening: LapOpening): AsyncGenerator<OnlineLapSourceRecord> {
  if (opening.clockAnchor) {
    assertSameClock(source, opening.clockAnchor);
    yield { record: opening.clockAnchor, scope: "context" };
  }
  if (source.gameId === "lmu") {
    for (const record of await readLmuContext(source, opening)) yield { record, scope: "context" };
  }
}

/** Parser context gathered before the lap. Created once per lap and changed in place. */
interface LapPrimer {
  readonly gameId: GameId;
  readonly firstOwned: NativeFrame;
  readonly f1Uid: bigint | null;
  readonly f1Packets: Map<number, { record: SessionCaptureRecord; order: number }>;
  f1Order: number;
  sawIRacingSession: boolean;
  readonly evoCutoff: number;
  readonly evoPrefix: NativeFrame[];
  readonly evoHistory: NativeFrame[];
}

function createLapPrimer({ gameId }: OnlineLapSource, firstOwned: NativeFrame): LapPrimer {
  const f1Uid = gameId === "f1-2025" && firstOwned.frame.length >= F1_HEADER_SIZE ? parseF1Header(firstOwned.frame).sessionUID : null;
  const evoOwnedAt = firstOwned.frameTimeMs;
  if (gameId === "ac-evo" && (typeof evoOwnedAt !== "number" || !Number.isFinite(evoOwnedAt) || evoOwnedAt <= 0)) {
    throw new OnlineLapSourceError("source_context_unavailable");
  }
  return {
    gameId, firstOwned, f1Uid, f1Packets: new Map(), f1Order: 0, sawIRacingSession: false,
    // The service permits two actual Evo polls. Never move their clocks or choose
    // older records to manufacture advances; replay must prove freshness or hold.
    evoCutoff: typeof evoOwnedAt === "number" ? evoOwnedAt - 1000 : Number.NaN,
    evoPrefix: [], evoHistory: [],
  };
}

function collectEvoPoll(primer: LapPrimer, record: NativeFrame, target: NativeFrame[]): void {
  const at = record.frameTimeMs;
  const ownedAt = primer.firstOwned.frameTimeMs;
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0 || typeof ownedAt !== "number" || at > ownedAt) {
    target.length = 0;
    return;
  }
  if (at < primer.evoCutoff) return;
  const previousAt = target.at(-1)?.frameTimeMs;
  if (previousAt !== undefined && at < previousAt) target.length = 0;
  target.push(record);
  if (target.length > 2) target.shift();
}

function collectF1Packet(primer: LapPrimer, record: NativeFrame): void {
  if (record.frame.length < F1_HEADER_SIZE) return;
  const header = parseF1Header(record.frame);
  if (header.packetFormat !== 2025 || header.sessionUID !== primer.f1Uid || header.packetId === F1_PACKET_IDS.CAR_SETUP) return;
  if (header.packetId > 15) throw new OnlineLapSourceError("source_context_unavailable");
  primer.f1Packets.set(header.packetId, { record, order: primer.f1Order++ });
}

/** Only iRacing replays every context frame; the other games replay a selection when the lap starts. */
function replaysContextFrame(primer: LapPrimer, record: SessionCaptureRecord): boolean {
  return record.kind === "frame" && primer.gameId === "iracing";
}

function primeContextRecord(primer: LapPrimer, record: SessionCaptureRecord, evoTarget: NativeFrame[]): boolean {
  if (record.kind === "frame") {
    if (primer.gameId === "f1-2025") collectF1Packet(primer, record);
    else if (primer.gameId === "ac-evo") collectEvoPoll(primer, record, evoTarget);
    else if (isIRacingSessionFrame(record.frame)) primer.sawIRacingSession = true;
  }
  return replaysContextFrame(primer, record);
}

/** Evo parts that ended before the context window cannot hold a usable poll, so their files stay unread. */
function endsBeforeEvoContext(primer: LapPrimer, { chunk }: OnlineSourceContextPart): boolean {
  return primer.gameId === "ac-evo" && chunk.lastTimestamp !== undefined && chunk.lastTimestamp < primer.evoCutoff;
}

async function* iteratePrimingContext(source: OnlineLapSource, primer: LapPrimer): AsyncGenerator<OnlineLapSourceRecord> {
  if (source.gameId !== "f1-2025" && source.gameId !== "iracing" && source.gameId !== "ac-evo") return;
  for await (const record of iterateSessionCaptureRecordsFromSource(source.capture, { strict: true })) {
    if (record.offset >= source.window.startByteOffset) break;
    if (primeContextRecord(primer, record, primer.evoPrefix)) yield { record, scope: "context" };
  }
  for (const part of source.contextParts) {
    if (endsBeforeEvoContext(primer, part)) continue;
    for await (const record of iterateOriginalCapturePartRecords(part)) {
      if (primeContextRecord(primer, record, primer.evoHistory)) yield { record, scope: "context" };
    }
  }
}

function f1Context({ f1Uid, f1Packets }: LapPrimer): SessionCaptureRecord[] {
  if (f1Uid === null || ![F1_PACKET_IDS.SESSION, F1_PACKET_IDS.LAP_DATA, F1_PACKET_IDS.PARTICIPANTS].every((id) => f1Packets.has(id))) throw new OnlineLapSourceError("source_context_unavailable");
  return [...f1Packets.values()].sort((a, b) => a.order - b.order).map((packet) => packet.record);
}

function evoContext({ evoPrefix, evoHistory }: LapPrimer): NativeFrame[] {
  // Prefer the original member chain. Add only genuinely earlier
  // pre-capture records; replaying an overlapping prefix would reset counters.
  const firstHistoryAt = evoHistory[0]?.frameTimeMs;
  const context = [...evoPrefix.filter((record) => record.frameTimeMs !== undefined &&
    (firstHistoryAt === undefined || record.frameTimeMs < firstHistoryAt)), ...evoHistory].slice(-2);
  if (context.length === 0) throw new OnlineLapSourceError("source_context_unavailable");
  return context;
}

function selectedContext(primer: LapPrimer): readonly SessionCaptureRecord[] {
  if (primer.gameId === "f1-2025") return f1Context(primer);
  if (primer.gameId === "ac-evo") return evoContext(primer);
  if (primer.gameId === "iracing" && !primer.sawIRacingSession && !isIRacingSessionFrame(primer.firstOwned.frame)) throw new OnlineLapSourceError("source_context_unavailable");
  return [];
}

/** The capture's own records before the lap, read once more after the context parts. */
function primeLapPrefix(primer: LapPrimer, record: SessionCaptureRecord): boolean {
  if (primer.gameId === "f1-2025" && record.kind === "frame") collectF1Packet(primer, record);
  return replaysContextFrame(primer, record);
}

interface LapProgress { primed: boolean; owned: number; trailing: number }

/** Scope of the next record at or after the lap start; null for one that is not sent, "end" once the window is full. */
function nextLapScope({ window }: OnlineLapSource, progress: LapProgress, record: SessionCaptureRecord): "lap" | "trailing_context" | "end" | null {
  if (record.kind !== "frame") {
    if (progress.owned < window.frameCount) throw new OnlineLapSourceError("source_context_unavailable");
    return null;
  }
  if (progress.owned < window.frameCount) {
    progress.owned++;
    return "lap";
  }
  if (progress.trailing >= window.trailingContextFrameCount) return "end";
  progress.trailing++;
  return "trailing_context";
}

function assertWholeLap({ window }: OnlineLapSource, { owned, trailing }: LapProgress): void {
  if (owned !== window.frameCount || trailing !== window.trailingContextFrameCount) throw new OnlineLapSourceError("source_unavailable");
}

async function* iterateLapWindow(source: OnlineLapSource, primer: LapPrimer): AsyncGenerator<OnlineLapSourceRecord> {
  const progress: LapProgress = { primed: false, owned: 0, trailing: 0 };
  for await (const record of iterateSessionCaptureRecordsFromSource(source.capture, { strict: true })) {
    if (record.offset < source.window.startByteOffset) {
      if (primeLapPrefix(primer, record)) yield { record, scope: "context" };
      continue;
    }
    if (!progress.primed) {
      progress.primed = true;
      for (const context of selectedContext(primer)) yield { record: context, scope: "context" };
    }
    const scope = nextLapScope(source, progress, record);
    if (scope === "end") break;
    if (scope) yield { record, scope };
  }
  assertWholeLap(source, progress);
}
