import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { canonicalTelemetryValue } from "@raceiq/telemetry-core/telemetry/replay/canonicalize";
import type { CanonicalTelemetryEnvelope, CanonicalTelemetryValue, SemanticTelemetryReplay, TelemetryRawReference } from "@raceiq/shared/telemetry/replay/contracts";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import type { CompiledTelemetryResolver, ResolvedValue, SemanticSlot, SourceObservation, TelemetryFrameView, TelemetryTimestamp } from "@raceiq/shared/telemetry/resolver/contracts";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { getLapById } from "../db/lap-read-queries";
import { getLapReplaySource, type LapReplaySource } from "../db/telemetry-replay-storage";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { createIRacingSourceDecoderState, decodeIRacingSourceFrame, type IRacingSourceDecoderState, type IRacingValue } from "@raceiq/capture-formats/iracing/source-frame";
import { PARSER_BOOTSTRAP_VERSION, iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { parseIRacingTrackGeography } from "@raceiq/capture-formats/iracing/session-info";
import { createRawCaptureIdentity, loadRawCaptureIdentity, type RawCaptureIdentity, rawCaptureObjectId } from "../session-capture/identity";
import { importedNativeValuesFor, loadSessionCapture, resolveLapCaptureArtifact } from "../session-capture/source-loader";
import { getLiveLapCaptureSnapshot } from "../db/live-capture-queries";
import { resolveLiveLapCaptureArtifact } from "../session-capture/source-loader";
import { encodeLmuContext } from "@raceiq/shared/telemetry/lmu-context";
import { lmuSourceTimestamp, lmuTelemetryTimestamp } from "@raceiq/shared/telemetry/lmu-source-time";
export interface QueryLapTelemetryOptions {
  readonly rawCaptureRequirement?: "provenance" | "native-values";
}

const defaultQueryLapTelemetryOptions: Required<QueryLapTelemetryOptions> = {
  rawCaptureRequirement: "provenance",
};


interface ReplayNativeFrame {
  packet: TelemetryPacket;
  nativeValues?: Readonly<Record<string, IRacingValue>>;
}

interface NativeReplayIdentity {
  sessionUID: string;
  sessionTick: number | null;
  sessionTimeMs: number | null;
  values: Readonly<Record<string, IRacingValue>>;
}

type IRacingParserStateWithSource = { source: IRacingSourceDecoderState };

function* iterateIRacingNativeFrames(source: LapReplaySource, capture: Buffer | undefined): Generator<Readonly<Record<string, IRacingValue>>, undefined, void> {
  for (const native of iterateIRacingNativeIdentities(source, capture, false)) yield native.values;
}

function* iterateIRacingNativeIdentities(source: LapReplaySource, capture: Buffer | undefined, includeTrailing = true): Generator<NativeReplayIdentity, undefined, void> {
  if (source.gameId !== "iracing" || !capture || source.rawByteOffset == null || source.rawFrameCount == null) return undefined;
  let decoderState = createIRacingSourceDecoderState();
  let replayFrames = 0;
  let found = false;
  let inContext = false;
  let sessionInfo = "";
  let sessionInfoUpdate = -1;
  let trackGeography: Readonly<Record<string, number>> = {};
  const frameLimit = source.rawFrameCount + (includeTrailing ? 1 : 0);
  for (const record of iterateSessionCaptureRecords(capture)) {
    if (record.kind === "segment-boundary") {
      decoderState = createIRacingSourceDecoderState();
      inContext = false;
      sessionInfo = "";
      sessionInfoUpdate = -1;
      trackGeography = {};
      continue;
    }
    if (record.kind === "segment-context") { inContext = true; continue; }
    if (record.kind === "segment-context-end") { inContext = false; continue; }
    if (record.kind === "parser-bootstrap") {
      if (record.gameId !== "iracing" || record.formatVersion !== PARSER_BOOTSTRAP_VERSION) {
        throw new Error("iRacing native replay received an incompatible parser bootstrap");
      }
      const game = getServerGame("iracing");
      if (!game.restoreParserCheckpoint) throw new Error("iRacing parser checkpoint restore unavailable");
      const state = game.createParserState();
      if (state == null) throw new Error("iRacing parser state unavailable");
      const restored = game.restoreParserCheckpoint(state, record.payload);
      if (typeof restored !== "object" || restored === null || !("source" in restored)) {
        throw new Error("iRacing parser checkpoint did not restore source decoder state");
      }
      decoderState = (restored as IRacingParserStateWithSource).source;
      continue;
    }
    if (record.kind !== "frame") continue;
    if (record.offset < source.rawByteOffset) {
      decodeIRacingSourceFrame(record.frame, decoderState);
      continue;
    }
    if (!found) {
      if (record.offset !== source.rawByteOffset) return undefined;
      found = true;
    }
    if (replayFrames >= frameLimit) break;
    const decoded = decodeIRacingSourceFrame(record.frame, decoderState);
    replayFrames++;
    if (!decoded) { decoderState = createIRacingSourceDecoderState(); continue; }
    if ("sessionInfo" in decoded && (decoded.sessionInfo !== sessionInfo || decoded.sessionInfoUpdate !== sessionInfoUpdate)) {
      for (const sourcePath of Object.keys(trackGeography)) delete decoded.values[sourcePath];
      sessionInfo = decoded.sessionInfo;
      sessionInfoUpdate = decoded.sessionInfoUpdate;
      trackGeography = parseIRacingTrackGeography(sessionInfo);
    }
    for (const [sourcePath, value] of Object.entries(trackGeography)) decoded.values[sourcePath] = value;
    if (inContext) continue;
    const { session, values } = decoded;
    const tick = values.SessionTick, time = values.SessionTime;
    yield {
      sessionUID: `${session.subSessionId}:${session.sessionId}:${session.sessionNum}`,
      sessionTick: typeof tick === "number" && Number.isInteger(tick) && tick >= 0 ? tick : null,
      sessionTimeMs: typeof time === "number" && Number.isFinite(time) && time >= 0 ? Math.round(time * 1000) : null,
      values,
    };
  }
  return undefined;
}


/** Test-only export for exact iRacing replay frame-window assertions. */
export const iterateIRacingNativeFramesForTest = iterateIRacingNativeFrames;

function replayIdentityKey(uid: string, tick: number, timeMs: number): string {
  return `${uid}\0${tick}\0${timeMs}`;
}

function matchNativeFrames(source: LapReplaySource, capture: Buffer, packets: readonly TelemetryPacket[]) {
  const byIdentity = new Map<string, number>();
  for (let index = 0; index < packets.length; index++) {
    const packet = packets[index];
    const tick = packet.iracing?.sessionTick;
    if (!packet.sessionUID || tick == null || !Number.isInteger(tick) || !Number.isFinite(packet.CurrentRaceTime)) continue;
    const key = replayIdentityKey(packet.sessionUID, tick, Math.round(packet.CurrentRaceTime * 1000));
    byIdentity.set(key, byIdentity.has(key) ? -1 : index);
  }
  const matches: (NativeReplayIdentity["values"] | undefined)[] = new Array(packets.length);
  for (const native of iterateIRacingNativeIdentities(source, capture)) {
    if (native.sessionTick === null || native.sessionTimeMs === null) continue;
    const key = replayIdentityKey(native.sessionUID, native.sessionTick, native.sessionTimeMs);
    const index = byIdentity.get(key);
    if (index === undefined || index < 0) continue;
    if (matches[index]) {
      matches[index] = undefined;
      byIdentity.delete(key);
    } else {
      matches[index] = { ...native.values };
    }
  }
  return matches;
}

function resolveRawReference(source: LapReplaySource, capture: RawCaptureIdentity | undefined): TelemetryRawReference | undefined {
  if (!capture) return undefined;
  const base: TelemetryRawReference = {
    objectId: source.captureChunkId ? `session:${source.sessionId}:lap-capture:${source.captureChunkId}` : rawCaptureObjectId(source.sessionId),
    contentHash: capture.contentHash,
    contentEncoding: "identity",
    storageEncoding: capture.storageEncoding,
  };
  if (source.rawFile?.toLowerCase().endsWith(".ibt")) return base;
  if (source.rawByteOffset == null || source.rawFrameCount == null) return undefined;
  return { ...base, byteOffset: source.rawByteOffset, frameCount: source.rawFrameCount };
}

function receivedTimestamp(createdAt: string): TelemetryTimestamp {
  const iso = createdAt.includes("T") ? createdAt : `${createdAt.replace(" ", "T")}Z`;
  const milliseconds = Date.parse(iso);
  if (!Number.isFinite(milliseconds)) {
    throw new Error(`Lap has invalid persistence timestamp: ${createdAt}`);
  }
  return { domain: "wall-clock", milliseconds };
}

function replayTimestamp(packet: TelemetryPacket, fallback: TelemetryTimestamp): TelemetryTimestamp {
  if (packet.extendedRaceIQ?.frameTimeMs !== undefined) return { domain: "wall-clock", milliseconds: packet.extendedRaceIQ.frameTimeMs };
  if (packet.gameId === "lmu" && packet.lmu && Number.isFinite(packet.TimestampMS)) return { domain: "wall-clock", milliseconds: packet.TimestampMS };
  if (packet.gameId === "acc" || packet.gameId === "ac-evo" || !Number.isFinite(packet.TimestampMS)) return fallback;
  return { domain: "session", milliseconds: packet.TimestampMS };
}

export interface ResolvedTelemetryReplayFrame {
  sequence: number;
  observedAt: TelemetryTimestamp;
  receivedAt: TelemetryTimestamp;
  packet: TelemetryPacket;
  view: TelemetryFrameView<ReplayNativeFrame>;
}

/** Consume each full-resolution frame before advancing the reusable resolver view. */
export function visitTelemetryReplayFrames(
  lapId: number,
  source: LapReplaySource,
  packets: readonly TelemetryPacket[],
  requestedSemanticIds: readonly string[],
  visit: (
    frame: ResolvedTelemetryReplayFrame,
    resolver: CompiledTelemetryResolver<ReplayNativeFrame>,
    slots: readonly SemanticSlot[],
  ) => void,
  rawCapture?: RawCaptureIdentity,
): string[] {
  if (requestedSemanticIds.length === 0) {
    throw new Error("At least one semantic ID is required for telemetry replay");
  }
  if (packets.length === 0) {
    throw new Error(`Lap ${lapId} has no replayable telemetry`);
  }

  const semanticIds = [...new Set(requestedSemanticIds)];
  const resolver = compileTelemetryResolver<ReplayNativeFrame>(TELEMETRY_CATALOG, {
    simulator: source.gameId,
    requested: semanticIds.map((semanticId) => ({ semanticId })),
  });
  const slots = semanticIds.map((semanticId) => resolver.slot(semanticId));
  const receivedAt = receivedTimestamp(source.createdAt);
  const nativeMatches = source.gameId === "iracing" && rawCapture?.bytes && !source.rawFile?.toLowerCase().endsWith(".ibt")
    ? matchNativeFrames(source, rawCapture.bytes, packets)
    : undefined;
  const nativeFrame: ReplayNativeFrame = { packet: packets[0] };
  let view: TelemetryFrameView<ReplayNativeFrame> | undefined;
  for (let sequence = 0; sequence < packets.length; sequence++) {
    const packet = packets[sequence];
    const observedAt = replayTimestamp(packet, receivedAt);
    const observation: SourceObservation = {
      timestamp: packet.gameId === "lmu" ? lmuTelemetryTimestamp(packet) ?? observedAt : observedAt,
      updateSequence: BigInt(sequence),
    };
    nativeFrame.packet = packet;
    nativeFrame.nativeValues = nativeMatches ? nativeMatches[sequence] : importedNativeValuesFor(packet) as Readonly<Record<string, IRacingValue>> | undefined;
    view = resolver.createFrameView(nativeFrame, observation, view, source.gameId === "lmu" ? lmuSourceTimestamp : undefined);
    visit({ sequence, observedAt, receivedAt, packet, view }, resolver, slots);
  }
  return semanticIds;
}

/**
 * Resolve preloaded native packets into canonical semantic envelopes.
 * Persistence and raw-capture I/O belong to callers.
 */
export function resolveTelemetryReplay(
  lapId: number,
  source: LapReplaySource,
  packets: readonly TelemetryPacket[],
  requestedSemanticIds: readonly string[],
  rawCapture?: RawCaptureIdentity,
): SemanticTelemetryReplay {
  const rawReference = resolveRawReference(source, rawCapture);
  const envelopes: CanonicalTelemetryEnvelope[] = new Array(packets.length);
  const target: ResolvedValue<unknown>[] = [];
  const semanticIds = visitTelemetryReplayFrames(lapId, source, packets, requestedSemanticIds, (frame, resolver, slots) => {
    const resolved = frame.view.resolveMany(slots, target);
    const values: CanonicalTelemetryValue[] = new Array(resolved.length);
    for (let index = 0; index < values.length; index++) {
      values[index] = canonicalTelemetryValue(slots[index], resolved[index]);
    }
    envelopes[frame.sequence] = {
      sessionId: String(source.sessionId),
      sequence: BigInt(frame.sequence),
      observedAt: frame.observedAt,
      receivedAt: frame.receivedAt,
      simulator: source.gameId,
      catalogVersion: resolver.catalogVersion,
      catalogHash: resolver.catalogHash,
      catalogSchemaVersion: resolver.schemaVersion,
      parserVersion: resolver.parserVersion,
      resolverVersion: resolver.resolverVersion,
      derivationVersion: resolver.derivationVersion,
      recordedWith: source.versionIdentity,
      values,
      rawReference,
      ...(source.gameId === "lmu" && frame.packet.lmuContext ? { lmu: encodeLmuContext(frame.packet.lmuContext) } : {}),
    };
  }, rawCapture);
  return {
    lapId,
    requestedSemanticIds: semanticIds,
    envelopes,
  };
}

/**
 * Replay one persisted lap through the current compiled semantic resolver.
 * Returned diagnostics expose mapping state, freshness, limitations, and source
 * provenance; callers never need to inspect simulator-specific packet fields.
 */
export async function queryLapTelemetryBySemanticId(
  lapId: number,
  requestedSemanticIds: readonly string[],
  options: QueryLapTelemetryOptions = {},
): Promise<SemanticTelemetryReplay | null> {
  if (requestedSemanticIds.length === 0) {
    throw new Error("At least one semantic ID is required for telemetry replay");
  }
  const [lap, source] = await Promise.all([getLapById(lapId), getLapReplaySource(lapId)]);
  if (!lap || !source) return null;
  if (lap.parseError) throw new Error(lap.parseError);

  const { rawCaptureRequirement } = { ...defaultQueryLapTelemetryOptions, ...options };
  const live = source.captureLayoutVersion === 3
    ? await getLiveLapCaptureSnapshot(source.sessionId, lapId)
    : null;
  const artifact = source.captureLayoutVersion === 3
    ? live ? resolveLiveLapCaptureArtifact(live.archivePath, live.snapshot) : undefined
    : source.captureLayoutVersion === 1 || source.captureLayoutVersion === 2
      ? await (() => {
        if (!source.captureManifestFile || !source.captureChunkId) {
          throw new Error(`Published capture layout for lap ${lapId} has incomplete capture references`);
        }
        return resolveLapCaptureArtifact(source.captureManifestFile, source.captureChunkId, lapId, source);
      })()
      : undefined;
  if (source.captureLayoutVersion != null && source.captureLayoutVersion !== 1 && source.captureLayoutVersion !== 2 && source.captureLayoutVersion !== 3) {
    throw new Error(`Unsupported capture layout version ${source.captureLayoutVersion} for lap ${lapId}`);
  }
  if (source.captureLayoutVersion === 3 && !artifact) throw new Error(`Live lap capture member for lap ${lapId} is not committed`);
  if ((source.captureLayoutVersion === 1 || source.captureLayoutVersion === 2) && !artifact) {
    throw new Error(`Published capture layout for lap ${lapId} has incomplete capture references`);
  }
  if (lap.telemetry.length === 0) throw new Error(`Lap ${lapId} has no replayable telemetry`);
  const capturePath = source.captureLayoutVersion == null ? source.rawFile : undefined;
  const needsRawCapture = rawCaptureRequirement === "provenance" || (source.gameId === "iracing" && !capturePath?.toLowerCase().endsWith(".ibt"));
  const rawCapture = needsRawCapture
    ? artifact
      ? createRawCaptureIdentity(
          await loadSessionCapture({ rawFile: artifact.path, artifact: artifact.artifact, source: null, gameId: source.gameId, carId: lap.carId, trackId: lap.trackId }),
          artifact.artifact ? "gzip" : "identity",
        )
      : capturePath ? await loadRawCaptureIdentity(capturePath) : undefined
    : undefined;
  const replaySource = artifact
    ? { ...source, rawByteOffset: artifact.chunk.ownedFrameByteOffset!, rawFrameCount: artifact.chunk.ownedFrameCount! }
    : source;
  return resolveTelemetryReplay(lapId, replaySource, lap.telemetry, requestedSemanticIds, rawCapture);
}
