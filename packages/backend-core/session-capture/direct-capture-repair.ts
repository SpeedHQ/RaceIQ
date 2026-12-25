import { createReadStream } from "node:fs";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import type { GameId } from "@raceiq/shared/games/ids";
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { Schema } from "effect";
import { getLMUPartitionSourceLength } from "@raceiq/capture-formats/lmu/partition";
import { encodeFrameLength, META_FRAME_BYTES, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { MAX_CANDIDATE_SUFFIX_FRAMES, MAX_CAPTURE_MANIFEST_BYTES, ManifestSchema, PublishedManifestSchema, TRAILING_CONTEXT_GAME_IDS, type Manifest, type PublishedManifest } from "@raceiq/capture-splitting";
import { db, readDb } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { isSessionActive } from "../telemetry/live-pipeline";
import { clearCaptureManifestCache, clearSessionCaptureCache, iterateSessionCaptureRecordsFromSource } from "./source-loader";
import { withSessionCaptureMaintenanceLock } from "./maintenance-lock";
import { persistCaptureManifest } from "./manifest-persistence";
import { classificationSourceSignature } from "./classification-migration";
import { and, eq, inArray, like, or } from "drizzle-orm";

export interface DirectCaptureRepairResult { repaired: number; failed: number; deferred: boolean }
type SessionRow = typeof sessions.$inferSelect;
type LapRow = typeof laps.$inferSelect;
type FrameRecord = Extract<SessionCaptureRecord, { kind: "frame" }>;
interface SettledInspection { rows: string; files: ReadonlyMap<string, string> }
const settledInspections = new Map<string, SettledInspection>();
function inspectionRowsKey(owners: SessionRow[], lapRows: LapRow[]): string {
  return JSON.stringify([
    owners.map((row) => [row.id, row.rawFile, row.captureManifestFile, row.captureLayoutVersion, row.gameId, row.carId, row.trackId]),
    lapRows.map((row) => [row.id, row.lapNumber, row.rawByteOffset, row.rawFrameCount, row.captureChunkId, row.sourceFrameStart, row.sourceFrameCount]),
  ]);
}
async function fileIdentity(path: string): Promise<string> {
  try { return classificationSourceSignature(await lstat(path)); }
  catch (error) { return (error as NodeJS.ErrnoException).code ?? "unreadable"; }
}
async function recordFileIdentities(files: Map<string, string>, paths: string[]): Promise<void> {
  const identities = await Promise.all(paths.map(fileIdentity));
  paths.forEach((path, index) => files.set(path, identities[index]!));
}
async function isSettled(path: string, rows: string): Promise<boolean> {
  const settled = settledInspections.get(path);
  if (!settled || settled.rows !== rows) return false;
  for (const [file, identity] of settled.files) {
    if (await fileIdentity(file) !== identity) return false;
  }
  return true;
}
function isTransientFailure(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    const code = (current as NodeJS.ErrnoException).code;
    if (typeof code === "string" && code !== "ENOENT" && /^(E[A-Z0-9]+$|SQLITE_)/.test(code)) return true;
  }
  return false;
}
function fail(message: string): never { throw new Error(message); }
async function safeFile(path: string, root: string): Promise<string> {
  if (isAbsolute(path) || basename(path) !== path || path === "." || path === "..") fail(`Unsafe capture member path: ${path}`);
  const candidate = resolve(root, path);
  const info = await lstat(candidate);
  if (!info.isFile() || info.isSymbolicLink()) fail(`Unsafe capture member: ${path}`);
  const real = await realpath(candidate);
  const rel = relative(root, real);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) fail(`Capture member escapes directory: ${path}`);
  return real;
}
async function parseManifest(path: string): Promise<PublishedManifest> {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) fail("Unsafe capture manifest");
  if (info.size > MAX_CAPTURE_MANIFEST_BYTES) fail("Oversized capture manifest");
  return Schema.decodeUnknownSync(PublishedManifestSchema)(JSON.parse((await readFile(path)).toString("utf8")));
}
async function parseRecoveryManifest(path: string): Promise<Manifest> {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) fail("Unsafe recovery manifest");
  if (info.size > MAX_CAPTURE_MANIFEST_BYTES) fail("Oversized recovery manifest");
  return Schema.decodeUnknownSync(ManifestSchema)(JSON.parse((await readFile(path)).toString("utf8")));
}
function mayUseRecovery(error: unknown): boolean {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
  return error instanceof SyntaxError || (error instanceof Error && error.name === "SchemaError");
}
async function validateChunk(path: string, chunk: Manifest["chunks"][number], gameId: GameId, lap: LapRow | undefined, nativeFrameStart: number, previousTail?: FrameRecord): Promise<{ nativeFrameCount: number; ownedNativeOrdinal?: number; legacyTrailingFrame?: FrameRecord; trailingFrames: number }> {
  if ((await stat(path)).size !== chunk.byteLength) fail(`Chunk ${chunk.id} byte length mismatch`);
  const source = { rawFile: path, source: null, gameId, carId: "", trackId: "", captureFormatVersion: 1 };
  let nativeOffset = chunk.sourceByteStart;
  let recordCount = 0;
  let ownedFrames = 0;
  let nativeFrameCount = 0;
  let ownedNativeOrdinal: number | undefined;
  let ownedNativeOffset: number | undefined;
  let trailingFrames = 0;
  let legacyTrailingFrame: FrameRecord | undefined;
  let bootstrapSeen = false;
  let inParserContext = false;
  for await (const record of iterateSessionCaptureRecordsFromSource(source, { strict: true, allowLegacyFullFrames: true })) {
    // Older direct captures can store the bootstrap as the first source record.
    const beforeSource = record.offset < chunk.sourceRecordByteOffset!;
    const inlineBootstrap = !bootstrapSeen && recordCount === 0 && record.offset === chunk.sourceRecordByteOffset;
    if (record.kind === "parser-bootstrap" && chunk.parserBootstrapHash !== undefined && (beforeSource || inlineBootstrap)) {
      if (bootstrapSeen || record.gameId !== gameId || createHash("sha256").update(record.payload).digest("hex") !== chunk.parserBootstrapHash) {
        fail(`Chunk ${chunk.id} parser bootstrap mismatch`);
      }
      bootstrapSeen = true;
    }
    if (beforeSource) continue;
    if (recordCount >= chunk.recordCount) {
      if (record.kind !== "frame") fail(`Chunk ${chunk.id} has unexpected trailing metadata`);
      trailingFrames++;
      // Older auxiliary chunks lost their duplicate boundary frame count.
      if (chunk.kind === "auxiliary" && chunk.trailingContextFrameCount === undefined && trailingFrames === 1) legacyTrailingFrame = record;
      continue;
    }
    if (recordCount === 0 && record.offset !== chunk.sourceRecordByteOffset) fail(`Chunk ${chunk.id} source offset is not record-aligned`);
    if (record.kind === "frame") {
      if (!inParserContext) {
        if (nativeFrameCount === 0 && previousTail &&
            (record.frameTimeMs !== previousTail.frameTimeMs || !record.frame.equals(previousTail.frame))) {
          fail(`Chunk ${chunk.id} does not match the preceding auxiliary boundary frame`);
        }
        if (record.offset === chunk.ownedFrameByteOffset) {
          ownedNativeOffset = nativeOffset;
          ownedNativeOrdinal = nativeFrameStart + nativeFrameCount;
        }
        nativeFrameCount++;
        if (ownedNativeOffset !== undefined) ownedFrames++;
      }
      const nativeLength = getLMUPartitionSourceLength(record.frame) ?? record.frame.length;
      nativeOffset += encodeFrameLength(nativeLength, record.frameTimeMs).length + nativeLength;
    } else {
      if (record.kind === "segment-context") inParserContext = true;
      if (record.kind === "segment-context-end") inParserContext = false;
      nativeOffset += record.endOffset - record.offset;
    }
    recordCount++;
  }
  if (recordCount !== chunk.recordCount || nativeOffset !== chunk.sourceByteEnd) fail(`Chunk ${chunk.id} range/count mismatch`);
  if (chunk.parserBootstrapHash !== undefined && !bootstrapSeen) fail(`Chunk ${chunk.id} parser bootstrap is missing`);
  if (lap && (ownedNativeOffset === undefined || ownedNativeOffset !== lap.rawByteOffset || ownedFrames !== chunk.ownedFrameCount)) {
    fail(`Lap ${lap.id} ownership mismatch`);
  }
  if (previousTail && nativeFrameCount === 0) fail(`Chunk ${chunk.id} lacks the preceding auxiliary boundary frame`);
  const declaredTrailing = chunk.trailingContextFrameCount ?? (legacyTrailingFrame ? 1 : 0);
  // Older recorders declared one trailing frame for a lap even when a multi-frame candidate suffix stayed in its file.
  const undercountedCandidateSuffix = chunk.kind === "lap" && !TRAILING_CONTEXT_GAME_IDS.has(gameId) &&
    declaredTrailing === 1 && trailingFrames > 1 && trailingFrames <= MAX_CANDIDATE_SUFFIX_FRAMES;
  if (trailingFrames !== declaredTrailing && !undercountedCandidateSuffix) fail(`Chunk ${chunk.id} trailing context mismatch`);
  return { nativeFrameCount, ownedNativeOrdinal, legacyTrailingFrame, trailingFrames };
}
async function inspect(manifestPath: string, manifest: Manifest, owner: SessionRow, lapRows: LapRow[]): Promise<{ ownedOrdinals: Map<string, number>; manifest: Manifest } | null> {
  if (manifest.version !== 3 || manifest.sourceCoordinates !== "native-wire-v1" || manifest.gameId !== owner.gameId) fail("Unsupported direct capture manifest");
  const root = await realpath(dirname(manifestPath));
  const chunkIds = new Set<string>();
  const lapIds = new Set<string>();
  let ordinal = 0;
  let sourceByte = META_FRAME_BYTES;
  let nativeFrameStart = 0;
  const ownedOrdinals = new Map<string, number>();
  let previousTail: FrameRecord | undefined;
  const correctedTrailing = new Map<string, number>();
  for (const chunk of manifest.chunks) {
    if (isSessionActive()) return null;
    if (chunk.firstOrdinal !== ordinal || chunk.sourceStart !== ordinal || chunk.sourceEnd - chunk.sourceStart !== chunk.recordCount || chunk.sourceByteStart !== sourceByte || chunk.sourceByteEnd < sourceByte) fail(`Chunk ${chunk.id} has discontinuous coordinates`);
    if (chunkIds.has(chunk.id)) fail(`Duplicate chunk ID ${chunk.id}`);
    chunkIds.add(chunk.id);
    let lap: LapRow | undefined;
    if (chunk.kind === "lap") {
      if (!chunk.lapId || chunk.lapNumber === undefined || chunk.ownedFrameByteOffset === undefined || chunk.ownedFrameCount === undefined || lapIds.has(chunk.lapId)) fail(`Invalid or duplicate lap chunk ${chunk.id}`);
      lap = lapRows.find((row) => String(row.id) === chunk.lapId);
      if (!lap) fail(`Manifest references unknown lap ${chunk.lapId}`);
      if (lap.lapNumber !== chunk.lapNumber || lap.rawFrameCount !== chunk.ownedFrameCount) fail(`Lap ${lap.id} ownership mismatch`);
      lapIds.add(chunk.lapId);
    } else if (chunk.lapId !== undefined || chunk.lapNumber !== undefined || chunk.ownedFrameByteOffset !== undefined || chunk.ownedFrameCount !== undefined) fail(`Auxiliary chunk ${chunk.id} has lap ownership`);
    if (chunk.recordCount > 0 && chunk.sourceRecordByteOffset === undefined) fail(`Chunk ${chunk.id} lacks sourceRecordByteOffset`);
    const range = await validateChunk(await safeFile(chunk.path, root), chunk, manifest.gameId, lap, nativeFrameStart, previousTail);
    previousTail = range.legacyTrailingFrame;
    if (chunk.kind === "lap" && chunk.trailingContextFrameCount !== undefined && range.trailingFrames !== chunk.trailingContextFrameCount) correctedTrailing.set(chunk.id, range.trailingFrames);
    nativeFrameStart += range.nativeFrameCount;
    if (chunk.lapId !== undefined && range.ownedNativeOrdinal !== undefined) ownedOrdinals.set(chunk.lapId, range.ownedNativeOrdinal);
    ordinal = chunk.sourceEnd;
    sourceByte = chunk.sourceByteEnd;
  }
  if (previousTail) fail("Unmatched trailing auxiliary boundary frame");
  if (ordinal !== manifest.sourceRecordCount || sourceByte !== manifest.sourceByteLength) fail("Manifest source totals mismatch");
  for (const lap of lapRows) {
    const chunk = manifest.chunks.find((item) => item.kind === "lap" && item.lapId === String(lap.id));
    if (lap.captureChunkId !== null && (!chunk || chunk.id !== lap.captureChunkId)) fail(`Published lap ${lap.id} references conflicting chunk`);
  }
  if (manifest.opponentCompanion && manifest.opponentRetention !== "removed" && manifest.opponentRetention !== "not-recorded") {
    const companion = manifest.opponentCompanion;
    const path = await safeFile(companion.file, root);
    const info = await stat(path);
    if (companion.committedPrefix.byteLength !== companion.byteLength || info.size !== companion.byteLength) fail("Companion committed evidence length mismatch");
    const hash = createHash("sha256");
    for await (const bytes of createReadStream(path)) hash.update(bytes);
    if (hash.digest("hex") !== companion.sha256) fail("Companion digest mismatch");
    let companionRecords = 0;
    for await (const record of iterateSessionCaptureRecordsFromSource(
      { rawFile: path, source: null, gameId: "lmu", carId: "", trackId: "", captureFormatVersion: 1 },
      { strict: true, allowLegacyFullFrames: true },
    )) {
      if (record.kind === "frame") companionRecords++;
    }
    if (companionRecords !== companion.committedPrefix.recordCount) fail("Companion committed record count mismatch");
  }
  if (correctedTrailing.size === 0) return { ownedOrdinals, manifest };
  return {
    ownedOrdinals,
    manifest: {
      ...manifest,
      chunks: manifest.chunks.map((chunk) => {
        const trailingContextFrameCount = correctedTrailing.get(chunk.id);
        return trailingContextFrameCount === undefined ? chunk : { ...chunk, trailingContextFrameCount };
      }),
    },
  };
}
function fullyPublished(owner: SessionRow, manifest: Manifest, lapRows: LapRow[], path: string, ownedOrdinals?: ReadonlyMap<string, number>): boolean {
  return owner.rawFile === path && owner.captureManifestFile === path && owner.captureLayoutVersion === 1 &&
    manifest.chunks.filter((chunk) => chunk.kind === "lap").every((chunk) => {
      const lap = lapRows.find((row) => String(row.id) === chunk.lapId);
      const expectedStart = ownedOrdinals?.get(chunk.lapId!) ?? (chunk.ownedFrameByteOffset === chunk.sourceRecordByteOffset ? chunk.firstOrdinal : undefined);
      return !!lap && expectedStart !== undefined && lap.captureChunkId === chunk.id && lap.sourceFrameStart === expectedStart && lap.sourceFrameCount === chunk.ownedFrameCount;
    }) &&
    lapRows.every((lap) => lap.captureChunkId === null || manifest.chunks.some((chunk) => chunk.kind === "lap" && chunk.id === lap.captureChunkId && chunk.lapId === String(lap.id)));
}
async function recheck(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], owner: SessionRow, lapRows: LapRow[], path: string): Promise<void> {
  const session = await tx.select().from(sessions).where(eq(sessions.id, owner.id)).get();
  if (!session || session.rawFile !== owner.rawFile || session.captureManifestFile !== owner.captureManifestFile || session.captureLayoutVersion !== owner.captureLayoutVersion || session.gameId !== owner.gameId || session.carId !== owner.carId || session.trackId !== owner.trackId) fail("Session reference changed during repair");
  const sameManifestOwners = await tx.select({ id: sessions.id }).from(sessions)
    .where(or(eq(sessions.rawFile, path), eq(sessions.captureManifestFile, path))).all();
  if (sameManifestOwners.length !== 1 || sameManifestOwners[0]!.id !== owner.id) fail("Manifest ownership changed during repair");
  const currentLaps = await tx.select().from(laps).where(eq(laps.sessionId, owner.id)).all();
  if (currentLaps.length !== lapRows.length) fail("Lap rows changed during repair");
  for (const lap of lapRows) {
    const current = currentLaps.find((row) => row.id === lap.id);
    if (!current || current.lapNumber !== lap.lapNumber || current.rawByteOffset !== lap.rawByteOffset || current.rawFrameCount !== lap.rawFrameCount || current.captureChunkId !== lap.captureChunkId || current.sourceFrameStart !== lap.sourceFrameStart || current.sourceFrameCount !== lap.sourceFrameCount) fail(`Lap ${lap.id} changed during repair`);
  }
}
export async function repairDirectCaptureManifests(): Promise<DirectCaptureRepairResult> {
  if (isSessionActive()) return { repaired: 0, failed: 0, deferred: true };
  return withSessionCaptureMaintenanceLock(async () => {
    if (isSessionActive()) return { repaired: 0, failed: 0, deferred: true };
    let repaired = 0;
    let failed = 0;
    const sessionRows = await readDb.select().from(sessions).where(or(
      like(sessions.captureManifestFile, "%capture-manifest.json"),
      like(sessions.rawFile, "%capture-manifest.json"),
    )).all();
    if (sessionRows.length === 0) {
      settledInspections.clear();
      return { repaired, failed, deferred: false };
    }
    const references = new Map<string, SessionRow[]>();
    const ownerIds = new Set<number>();
    for (const row of sessionRows) {
      for (const path of new Set([row.captureManifestFile, row.rawFile].filter((value): value is string => value !== null && value.endsWith("capture-manifest.json")))) {
        const key = resolve(path);
        const owners = references.get(key) ?? [];
        owners.push(row);
        references.set(key, owners);
        ownerIds.add(row.id);
      }
    }
    for (const path of settledInspections.keys()) {
      if (!references.has(path)) settledInspections.delete(path);
    }
    const lapRowsAll = ownerIds.size > 0 ? await readDb.select().from(laps).where(inArray(laps.sessionId, [...ownerIds])).all() : [];
    const lapsBySession = new Map<number, LapRow[]>();
    for (const lap of lapRowsAll) {
      const rows = lapsBySession.get(lap.sessionId) ?? [];
      rows.push(lap);
      lapsBySession.set(lap.sessionId, rows);
    }
    for (const [path, owners] of references) {
      if (isSessionActive()) return { repaired, failed, deferred: true };
      const owner = owners[0]!;
      const ownedLaps = lapsBySession.get(owner.id) ?? [];
      const rows = inspectionRowsKey(owners, ownedLaps);
      if (await isSettled(path, rows)) continue;
      settledInspections.delete(path);
      const files = new Map<string, string>();
      let publishing = false;
      try {
        await recordFileIdentities(files, [path, `${path}.recovery`]);
        let primary: PublishedManifest | null = null;
        let backupRequired = false;
        let primaryMissing = false;
        try { primary = await parseManifest(path); }
        catch (error) {
          if (!mayUseRecovery(error)) throw error;
          backupRequired = true;
          primaryMissing = (error as NodeJS.ErrnoException).code === "ENOENT";
        }
        let candidate: Manifest;
        if (primary && primary.version !== 3) continue;
        if (primary?.version === 3 && primary.sourceCoordinates !== "native-wire-v1") continue;
        if (primary) candidate = primary;
        else {
          try {
            candidate = await parseRecoveryManifest(`${path}.recovery`);
          } catch (error) {
            if (primaryMissing && (error as NodeJS.ErrnoException).code === "ENOENT") {
              // Startup cleanup in another worker can remove a capture after this pass lists it.
              const remaining = await readDb.select({ id: sessions.id }).from(sessions).where(or(
                inArray(sessions.id, owners.map(({ id }) => id)),
                eq(sessions.rawFile, path),
                eq(sessions.captureManifestFile, path),
              )).get();
              if (!remaining) continue;
            }
            throw error;
          }
        }
        if (owners.length !== 1) fail("Manifest is referenced by multiple sessions");
        if (primary?.version === 3 && fullyPublished(owner, primary, ownedLaps, path)) continue;
        if (owner.rawFile !== path && owner.captureManifestFile !== path) fail("Manifest reference changed");
        const evidence = candidate.chunks.map((chunk) => chunk.path);
        if (candidate.opponentCompanion) evidence.push(candidate.opponentCompanion.file);
        await recordFileIdentities(files, evidence.map((file) => resolve(dirname(path), file)));
        const inspected = await inspect(path, candidate, owner, ownedLaps);
        if (!inspected) return { repaired, failed, deferred: true };
        const ownedOrdinals = inspected.ownedOrdinals;
        const manifestCorrected = inspected.manifest !== candidate;
        candidate = inspected.manifest;
        if (!backupRequired && !manifestCorrected && fullyPublished(owner, candidate, ownedLaps, path, ownedOrdinals)) {
          settledInspections.set(path, { rows, files });
          continue;
        }
        publishing = true;
        if (isSessionActive()) return { repaired, failed, deferred: true };
        await withDatabaseWrite(() => db.transaction(async (tx) => recheck(tx, owner, ownedLaps, path)));
        if (isSessionActive()) return { repaired, failed, deferred: true };
        if (backupRequired || manifestCorrected) await persistCaptureManifest(path, candidate);
        await withDatabaseWrite(() => db.transaction(async (tx) => {
          if (isSessionActive()) fail("Capture became active before publication");
          await recheck(tx, owner, ownedLaps, path);
          for (const chunk of candidate.chunks) {
            if (chunk.kind !== "lap") continue;
            const lap = ownedLaps.find((row) => String(row.id) === chunk.lapId)!;
            await tx.update(laps).set({ captureChunkId: chunk.id, sourceFrameStart: ownedOrdinals.get(chunk.lapId!)!, sourceFrameCount: chunk.ownedFrameCount }).where(and(eq(laps.id, lap.id), eq(laps.sessionId, owner.id))).run();
          }
          await tx.update(sessions).set({ rawFile: path, captureManifestFile: path, captureLayoutVersion: 1 }).where(eq(sessions.id, owner.id)).run();
        }));
        clearCaptureManifestCache(path);
        clearSessionCaptureCache(path);
        repaired++;
      } catch (error) {
        failed++;
        if (!publishing && !isTransientFailure(error)) settledInspections.set(path, { rows, files });
        console.error("[CaptureRepair] Failed manifest repair", path, error);
      }
    }
    return { repaired, failed, deferred: false };
  });
}
