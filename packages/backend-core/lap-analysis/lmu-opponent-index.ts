import { createHash, randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import { open, lstat, mkdir, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { LmuLiveContext } from "@raceiq/shared/telemetry/lmu";
import { replaceFile, syncDirectory } from "@raceiq/capture-formats/session/durable-directory";
import type { PublishedManifest } from "@raceiq/capture-splitting";
import { MAX_CAPTURE_MANIFEST_BYTES } from "@raceiq/capture-splitting";
import type { SessionCaptureSource } from "../session-capture/source-loader";
import { loadCaptureManifest } from "../session-capture/source-loader";
import { isUnmanifestedLegacyNativeSource, readLmuOpponentRetention } from "../session-capture/lmu-companion";
import { recordLmuOpponentIndexMetrics } from "../session-capture/test-instrumentation";
import {
  LmuOpponentAdmissionError,
  LmuOpponentLapIndexer,
  LmuOpponentSourceError,
  iterateLmuOpponentCaptureFrames,
  type LmuOpponentLapIndexRecord,
  type LmuOpponentLapInterval,
} from "./lmu-opponent-laps";
import {
  decodeLmuOpponentLapBin,
  decodeLmuPlayerLapBin,
  LmuLapBinError,
  writeAll,
  type LmuPlayerScoringRow,
} from "./lmu-opponent-lap-bin";
import { LmuOpponentLapFiles, LmuPlayerLapFiles, OPPONENT_LAP_DIRECTORY, PLAYER_LAP_DIRECTORY } from "./lmu-opponent-lap-files";
import type { OpponentLapSummary, OpponentSessionSummary } from "@raceiq/shared/racing/sessions/opponent-laps";
import {
  createLmuOpponentSummaryFacts,
  groupLmuOpponentSessions,
  sortLmuOpponentSummaryFacts,
  summarizeLmuOpponentSummaryFacts,
  type LmuOpponentSummaryFacts,
} from "./lmu-opponent-summary";
import {
  LMU_OPPONENT_INDEX_ALGORITHM_VERSION,
  LMU_OPPONENT_INDEX_MAX_ARTIFACT_BYTES,
  LMU_OPPONENT_INDEX_MAX_INTERVALS,
  LMU_OPPONENT_INDEX_MAX_METADATA_BYTES,
  LMU_OPPONENT_INDEX_SCHEMA_VERSION,
  parseLmuOpponentIndexManifest,
  storedLmuOpponentIndexManifest,
  type LmuOpponentIndexInterval,
  type LmuOpponentIndexManifest,
  type LmuOpponentIndexSourceDependency,
  type LmuOpponentLapArtifact,
  type LmuOpponentPlayerChannelFacts,
} from "./lmu-opponent-index-schema";
export type { LmuOpponentIndexSourceDependency } from "./lmu-opponent-index-schema";

const INDEX_FILE_NAME = "index.json";
const METADATA_LIMIT_MIB = LMU_OPPONENT_INDEX_MAX_METADATA_BYTES / (1024 * 1024);
const STAGING_PREFIX = ".staging-";
const PUBLICATION_PREFIX = "publication-";
const INVALIDATED_PREFIX = ".invalidated-";

type LmuOpponentIndexErrorCode =
  | "INDEX_NOT_FOUND"
  | "INDEX_INCOMPATIBLE"
  | "INDEX_CORRUPT"
  | "SOURCE_CHANGED"
  | "SOURCE_UNAVAILABLE"
  | "ARTIFACT_CORRUPT"
  | "PLAYER_FACTS_NOT_FOUND";

export class LmuOpponentIndexError extends Error {
  readonly code: LmuOpponentIndexErrorCode;
  constructor(code: LmuOpponentIndexErrorCode, message: string) {
    super(message);
    this.name = "LmuOpponentIndexError";
    this.code = code;
  }
}

export interface LmuOpponentIndexStagedPublication {
  stagingDirectory: string;
  publicationDirectory: string;
  /** Staging manifest path; caller renames stagingDirectory atomically before switching reference. */
  manifestPath: string;
  /** Final immutable path expected after caller renames stagingDirectory. */
  publicationPath: string;
  manifest: LmuOpponentIndexManifest;
}

type LmuOpponentIndexAdmission = () => Promise<boolean>;
type LmuOpponentIndexPublish = (staged: LmuOpponentIndexStagedPublication) => Promise<boolean>;

interface BuildLmuOpponentIndexOptions {
  source: SessionCaptureSource;
  sourceRevision: string;
  sourceDependencies: readonly LmuOpponentIndexSourceDependency[];
  /** Precomputed facts, or a collector fed by the index scan so the source is read once. */
  playerLapFacts: readonly LmuOpponentPlayerChannelFacts[] | LmuOpponentPlayerLapFactsCollector;
  /** Lifecycle-owned `<sourcePath>.opponent-index/` root. */
  indexRoot: string;
  admission: LmuOpponentIndexAdmission;
  publish: LmuOpponentIndexPublish;
}

export interface LmuOpponentPlayerLapFactsCollector {
  /** Called once per source frame record, in source order. Returns the player laps that contain this frame. */
  observe(sourceOffset: number, context: LmuLiveContext | undefined): readonly number[];
  facts(): readonly LmuOpponentPlayerChannelFacts[];
}

interface LmuOpponentIndexBuildStats {
  sourceFramesScanned: number;
  artifactsWritten: number;
  bytesWritten: number;
}

export interface LmuOpponentIndexBuildResult {
  published: boolean;
  publicationPath: string | null;
  manifest: LmuOpponentIndexManifest | null;
  stats: LmuOpponentIndexBuildStats;
}

export interface LmuOpponentIndex {
  publicationPath: string;
  manifest: LmuOpponentIndexManifest;
}

interface LmuOpponentIntervalReadStats {
  artifactsRead: number;
  bytesRead: number;
  framesDecoded: number;
}

type LmuOpponentLoadedInterval = LmuOpponentLapInterval & { stats: LmuOpponentIntervalReadStats };

interface LmuOpponentIndexArtifact {
  path: string;
  kind: "state" | "publication" | "staging" | "invalidated" | "other";
  bytes: number;
}

interface LmuOpponentIndexInventory {
  rootPath: string;
  artifacts: readonly LmuOpponentIndexArtifact[];
  totalBytes: number;
}

async function readBoundedFile(filePath: string, maxBytes: number, expectedLength?: number): Promise<Buffer> {
  const limit = expectedLength ?? maxBytes;
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > maxBytes) {
    throw new RangeError("Opponent index file exceeds size limit");
  }
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(limit + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > limit) throw new RangeError("Opponent index file exceeds size limit");
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

function jsonBytes(value: unknown): Buffer {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError("Opponent index record is not JSON serializable");
  return Buffer.from(json, "utf8");
}

function sameDependencies(
  left: readonly LmuOpponentIndexSourceDependency[],
  right: readonly LmuOpponentIndexSourceDependency[],
): boolean {
  const normalize = (dependencies: readonly LmuOpponentIndexSourceDependency[]) => [...dependencies]
    .sort((a, b) => a.role.localeCompare(b.role) || a.path.localeCompare(b.path))
    .map(({ role, path, dev, ino, size, mtimeMs, ctimeMs }) => [role, path, dev, ino, size, mtimeMs, ctimeMs]);
  return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right));
}

async function fileDependency(role: string, filePath: string): Promise<LmuOpponentIndexSourceDependency> {
  let resolvedPath: string;
  try {
    resolvedPath = await realpath(resolve(filePath));
  } catch {
    throw new LmuOpponentIndexError("SOURCE_CHANGED", `Opponent source dependency is unavailable: ${filePath}`);
  }
  const info = await stat(resolvedPath).catch(() => null);
  if (!info?.isFile()) throw new LmuOpponentIndexError("SOURCE_CHANGED", `Opponent source dependency is not a file: ${filePath}`);
  return {
    role,
    path: resolvedPath,
    dev: String(info.dev),
    ino: String(info.ino),
    size: info.size,
    mtimeMs: info.mtimeMs,
    ctimeMs: info.ctimeMs,
  };
}

function assertManifestRelativePath(root: string, relativePath: string): string {
  if (!relativePath || isAbsolute(relativePath)) throw new LmuOpponentIndexError("INDEX_CORRUPT", "Capture manifest contains an absolute or empty dependency path");
  const resolved = resolve(root, relativePath);
  const rel = relative(root, resolved);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new LmuOpponentIndexError("INDEX_CORRUPT", "Capture manifest dependency escapes its directory");
  }
  return resolved;
}

export async function describeLmuOpponentSource(source: SessionCaptureSource): Promise<{
  sourceRevision: string;
  sourceDependencies: readonly LmuOpponentIndexSourceDependency[];
}> {
  if (source.gameId !== "lmu" || source.artifact) {
    throw new LmuOpponentIndexError("INDEX_INCOMPATIBLE", "Opponent index requires a whole-session LMU source manifest");
  }
  const dependencies: LmuOpponentIndexSourceDependency[] = [];
  const manifestPath = source.rawFile.endsWith("manifest.json") ? resolve(source.rawFile) : null;
  if (!manifestPath) {
    const sourceDependency = await fileDependency("source", source.rawFile);
    return {
      sourceRevision: `${sourceDependency.dev}:${sourceDependency.ino}:${sourceDependency.size}:${sourceDependency.mtimeMs}`,
      sourceDependencies: [sourceDependency],
    };
  }
  const manifestInfo = await stat(manifestPath).catch(() => null);
  if (!manifestInfo?.isFile() || manifestInfo.size > MAX_CAPTURE_MANIFEST_BYTES) {
    throw new LmuOpponentIndexError("SOURCE_CHANGED", "Capture manifest is unavailable or exceeds its size limit");
  }
  let manifest: PublishedManifest;
  try {
    manifest = await loadCaptureManifest(manifestPath);
  } catch (error) {
    throw new LmuOpponentIndexError("INDEX_CORRUPT", error instanceof Error ? error.message : "Capture manifest is invalid");
  }
  const manifestDependency = await fileDependency("manifest", manifestPath);
  dependencies.push(manifestDependency);
  const directory = await realpath(dirname(manifestPath));
  if (manifest.version === 3) {
    for (const chunk of manifest.chunks) {
      const chunkPath = assertManifestRelativePath(directory, chunk.path);
      const resolved = await realpath(chunkPath).catch(() => {
        throw new LmuOpponentIndexError("SOURCE_CHANGED", `Capture chunk is unavailable: ${chunk.id}`);
      });
      const rel = relative(directory, resolved);
      if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        throw new LmuOpponentIndexError("INDEX_CORRUPT", `Capture chunk escapes manifest directory: ${chunk.id}`);
      }
      dependencies.push(await fileDependency(`chunk:${chunk.id}`, resolved));
    }
    if (manifest.opponentCompanion) {
      const companionPath = assertManifestRelativePath(directory, manifest.opponentCompanion.file);
      const resolved = await realpath(companionPath).catch(() => {
        throw new LmuOpponentIndexError("SOURCE_CHANGED", "LMU opponent companion is unavailable");
      });
      const rel = relative(directory, resolved);
      if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        throw new LmuOpponentIndexError("INDEX_CORRUPT", "LMU opponent companion escapes manifest directory");
      }
      dependencies.push(await fileDependency("opponent-companion", resolved));
    }
  } else {
    const archivePath = assertManifestRelativePath(directory, manifest.archiveFile);
    const resolved = await realpath(archivePath).catch(() => {
      throw new LmuOpponentIndexError("SOURCE_CHANGED", "Capture archive is unavailable");
    });
    const rel = relative(directory, resolved);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new LmuOpponentIndexError("INDEX_CORRUPT", "Capture archive escapes manifest directory");
    }
    dependencies.push(await fileDependency("archive", resolved));
  }
  dependencies.sort((a, b) => a.role.localeCompare(b.role) || a.path.localeCompare(b.path));
  return { sourceRevision: manifest.sourceRevision, sourceDependencies: dependencies };
}


async function assertCurrentSource(
  source: SessionCaptureSource,
  sourceRevision: string,
  sourceDependencies: readonly LmuOpponentIndexSourceDependency[],
  admission: LmuOpponentIndexAdmission,
): Promise<void> {
  if (!(await admission())) throw new LmuOpponentAdmissionError();
  const current = await describeLmuOpponentSource(source);
  if (current.sourceRevision !== sourceRevision || !sameDependencies(current.sourceDependencies, sourceDependencies)) {
    throw new LmuOpponentIndexError("SOURCE_CHANGED", "Opponent source dependency identities changed");
  }
  const retention = await readLmuOpponentRetention(source.rawFile, { admission }).catch((error) => {
    if (error instanceof LmuOpponentAdmissionError) throw error;
    throw new LmuOpponentIndexError("SOURCE_UNAVAILABLE", error instanceof Error ? error.message : "LMU source validation failed");
  });
  if (retention.sourceRevision !== sourceRevision) {
    throw new LmuOpponentIndexError("SOURCE_CHANGED", "Opponent source revision changed");
  }
  const legacyNativeSource = retention.opponentAvailability === "incomplete" &&
    source.gameId === "lmu" && await isUnmanifestedLegacyNativeSource(source.rawFile);
  if (retention.opponentRetention !== "retained" ||
      (retention.opponentAvailability !== "complete" && !legacyNativeSource)) {
    throw new LmuOpponentIndexError("SOURCE_UNAVAILABLE", "LMU opponent source is not completely retained");
  }
  if (!(await admission())) throw new LmuOpponentAdmissionError();
}

async function tryRemove(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true }).catch(() => undefined);
}

function factsForRecord(record: LmuOpponentLapIndexRecord): LmuOpponentSummaryFacts {
  return createLmuOpponentSummaryFacts({
    opponentLapId: record.opponentLapId,
    sessionKey: record.sessionKey,
    vehicleId: record.vehicleId,
    incarnation: record.incarnation,
    lapNumber: record.lapNumber,
    coverage: record.coverage,
    validity: record.validity,
    endSequence: record.endSequence,
    lastCompetitor: record.lastCompetitor,
    opponentNumericChannelIds: record.opponentNumericChannelIds,
  });
}

function asErrno(error: unknown): NodeJS.ErrnoException {
  return error as NodeJS.ErrnoException;
}

async function scanOpponentSource(
  options: BuildLmuOpponentIndexOptions,
  opponentLaps: LmuOpponentLapFiles,
  playerLaps: LmuPlayerLapFiles,
  stats: LmuOpponentIndexBuildStats,
): Promise<void> {
  const indexer = new LmuOpponentLapIndexer();
  const collector = "observe" in options.playerLapFacts ? options.playerLapFacts : null;
  const checkLapLimit = () => {
    if (opponentLaps.laps.length > LMU_OPPONENT_INDEX_MAX_INTERVALS) {
      throw new LmuOpponentIndexError("INDEX_INCOMPATIBLE", "Opponent index interval limit exceeded");
    }
  };
  let frameIndex = 0;
  let sourceOffset = 0;
  for await (const frame of iterateLmuOpponentCaptureFrames(options.source, {
    retainSourceFrames: false,
    onSourceFrame: (offset) => {
      stats.sourceFramesScanned++;
      sourceOffset = offset;
    },
    admission: options.admission,
  })) {
    if (!Number.isSafeInteger(frameIndex)) throw new LmuOpponentIndexError("INDEX_INCOMPATIBLE", "Opponent source has too many observations");
    if (collector) await playerLaps.record(collector.observe(sourceOffset, frame.lmuContext), frame.lmuContext);
    await opponentLaps.record(frame, frameIndex, indexer.push(frame, frameIndex));
    checkLapLimit();
    frameIndex++;
  }
  for (const event of indexer.finish()) {
    if (event.kind !== "sample") await opponentLaps.close(event);
  }
  checkLapLimit();
  await playerLaps.finish();
}

async function createStoredManifest(
  options: BuildLmuOpponentIndexOptions,
  { laps }: LmuOpponentLapFiles,
  { artifacts }: LmuPlayerLapFiles,
  checkAdmission: () => Promise<void>,
): Promise<object> {
  const intervalByFacts = new Map<LmuOpponentSummaryFacts, LmuOpponentIndexInterval>();
  for (const [lapIndex, { record, artifact }] of laps.entries()) {
    if (lapIndex > 0 && lapIndex % 256 === 0) await checkAdmission();
    const facts = factsForRecord(record);
    intervalByFacts.set(facts, { ...facts, startSequence: record.startSequence, endSequence: record.endSequence, artifact });
  }
  const summaries = sortLmuOpponentSummaryFacts([...intervalByFacts.keys()]);
  const sourceFacts = "observe" in options.playerLapFacts ? options.playerLapFacts.facts() : options.playerLapFacts;
  return storedLmuOpponentIndexManifest({
    schemaVersion: LMU_OPPONENT_INDEX_SCHEMA_VERSION,
    algorithmVersion: LMU_OPPONENT_INDEX_ALGORITHM_VERSION,
    sourceRevision: options.sourceRevision,
    sourceDependencies: options.sourceDependencies,
    playerLapFacts: sourceFacts.map((facts) => ({
      playerLapId: facts.playerLapId,
      comparableChannelIds: [...new Set(facts.comparableChannelIds)].sort(),
      artifact: artifacts.get(facts.playerLapId) ?? null,
    })),
    summaries,
    sessions: groupLmuOpponentSessions(summaries.map((summary) => summarizeLmuOpponentSummaryFacts(summary, []))),
    intervals: summaries.map((summary) => intervalByFacts.get(summary)!),
  });
}

async function writeManifest(manifestPath: string, stored: object): Promise<number> {
  const bytes = jsonBytes(stored);
  if (bytes.byteLength > LMU_OPPONENT_INDEX_MAX_METADATA_BYTES) {
    throw new LmuOpponentIndexError("INDEX_INCOMPATIBLE", `Opponent index metadata exceeds ${METADATA_LIMIT_MIB} MiB limit`);
  }
  const handle = await open(manifestPath, "wx");
  try {
    await writeAll(handle, bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  return bytes.byteLength;
}

function buildFailure(error: unknown): unknown {
  if (error instanceof LmuOpponentIndexError || error instanceof LmuOpponentSourceError) return error;
  if (error instanceof LmuLapBinError) return new LmuOpponentIndexError("INDEX_INCOMPATIBLE", error.message);
  const { code } = asErrno(error);
  if (code === "ENOENT" || code === "EIO" || code === "EACCES") {
    return new LmuOpponentIndexError("SOURCE_CHANGED", error instanceof Error ? error.message : "Opponent index storage failed");
  }
  return error;
}

export async function buildLmuOpponentIndex(options: BuildLmuOpponentIndexOptions): Promise<LmuOpponentIndexBuildResult> {
  const stats: LmuOpponentIndexBuildStats = { sourceFramesScanned: 0, artifactsWritten: 0, bytesWritten: 0 };
  const root = resolve(options.indexRoot);
  const publicationId = randomUUID();
  const stagingDirectory = join(root, `${STAGING_PREFIX}${publicationId}`);
  const publicationDirectory = join(root, `${PUBLICATION_PREFIX}${publicationId}`);
  const manifestPath = join(stagingDirectory, INDEX_FILE_NAME);
  const publicationPath = join(publicationDirectory, INDEX_FILE_NAME);
  const opponentLaps = new LmuOpponentLapFiles(stagingDirectory, options.sourceRevision);
  const playerLaps = new LmuPlayerLapFiles(stagingDirectory, options.sourceRevision);
  const checkSource = () =>
    assertCurrentSource(options.source, options.sourceRevision, options.sourceDependencies, options.admission);
  const checkAdmission = async () => {
    if (!(await options.admission())) throw new LmuOpponentAdmissionError();
  };

  try {
    await checkSource();
    await mkdir(join(stagingDirectory, OPPONENT_LAP_DIRECTORY), { recursive: true });
    await mkdir(join(stagingDirectory, PLAYER_LAP_DIRECTORY));
    await scanOpponentSource(options, opponentLaps, playerLaps, stats);
    await checkAdmission();
    await checkSource();

    const stored = await createStoredManifest(options, opponentLaps, playerLaps, checkAdmission);
    const manifest = parseLmuOpponentIndexManifest(stored);
    stats.bytesWritten += await writeManifest(manifestPath, stored);
    for (const artifact of [...opponentLaps.laps.map((lap) => lap.artifact), ...playerLaps.artifacts.values()]) {
      stats.artifactsWritten++;
      stats.bytesWritten += artifact.byteLength;
    }
    await checkAdmission();
    await checkSource();
    const published = await options.publish({ stagingDirectory, publicationDirectory, manifestPath, publicationPath, manifest });
    if (published) return { published: true, publicationPath, manifest, stats };
    await tryRemove(stagingDirectory);
    return { published: false, publicationPath: null, manifest: null, stats };
  } catch (error) {
    opponentLaps.abort();
    playerLaps.abort();
    await tryRemove(stagingDirectory);
    if (error instanceof LmuOpponentAdmissionError) return { published: false, publicationPath: null, manifest: null, stats };
    throw buildFailure(error);
  }
}

async function currentDependencyIdentity(dependency: LmuOpponentIndexSourceDependency): Promise<boolean> {
  try {
    const resolved = await realpath(dependency.path);
    if (resolved !== dependency.path) return false;
    const info = await stat(resolved);
    return info.isFile() && String(info.dev) === dependency.dev && String(info.ino) === dependency.ino &&
      info.size === dependency.size && info.mtimeMs === dependency.mtimeMs && info.ctimeMs === dependency.ctimeMs;
  } catch {
    return false;
  }
}

function stableDependencies(dependencies: readonly LmuOpponentIndexSourceDependency[]): LmuOpponentIndexSourceDependency[] {
  return [...dependencies].sort((a, b) => a.role.localeCompare(b.role) || a.path.localeCompare(b.path));
}

interface ExpectedLmuOpponentSource {
  sourceRevision: string;
  sourceDependencies: readonly LmuOpponentIndexSourceDependency[];
}

async function statPublishedManifest(publicationPath: string): Promise<{ manifestPath: string; info: Stats }> {
  const manifestPath = resolve(publicationPath);
  const publicationDirectory = dirname(manifestPath);
  if (basename(manifestPath) !== INDEX_FILE_NAME || !basename(publicationDirectory).startsWith(PUBLICATION_PREFIX)) {
    throw new LmuOpponentIndexError("INDEX_NOT_FOUND", "Opponent publication path must name a published index.json");
  }
  const publicationInfo = await lstat(publicationDirectory).catch(() => null);
  if (!publicationInfo?.isDirectory() || publicationInfo.isSymbolicLink()) {
    throw new LmuOpponentIndexError("INDEX_NOT_FOUND", "Opponent publication directory is unavailable");
  }
  const info = await lstat(manifestPath).catch(() => null);
  if (!info?.isFile() || info.isSymbolicLink()) throw new LmuOpponentIndexError("INDEX_NOT_FOUND", "Opponent index manifest is unavailable");
  return { manifestPath, info };
}

async function assertDependenciesCurrent(dependencies: readonly LmuOpponentIndexSourceDependency[]): Promise<void> {
  for (const dependency of stableDependencies(dependencies)) {
    if (!(await currentDependencyIdentity(dependency))) {
      throw new LmuOpponentIndexError("SOURCE_CHANGED", `Opponent source dependency changed: ${dependency.role}`);
    }
  }
}

const MAX_VALIDATED_INDEXES = 2_048;
const validatedIndexes = new Map<string, string>();

function validationIdentity(info: Stats, expected: ExpectedLmuOpponentSource): string {
  return createHash("sha256").update(JSON.stringify([
    info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs, expected.sourceRevision, expected.sourceDependencies,
  ])).digest("base64");
}

/** Checks a published index without returning it, so an unchanged index is parsed only once. */
export async function validateLmuOpponentIndex(publicationPath: string, expected: ExpectedLmuOpponentSource): Promise<void> {
  const { manifestPath, info } = await statPublishedManifest(publicationPath);
  const identity = validationIdentity(info, expected);
  const known = validatedIndexes.get(manifestPath) === identity;
  validatedIndexes.delete(manifestPath);
  if (known) await assertDependenciesCurrent(expected.sourceDependencies);
  else await readLmuOpponentIndex(manifestPath, expected);
  validatedIndexes.set(manifestPath, identity);
  if (validatedIndexes.size > MAX_VALIDATED_INDEXES) validatedIndexes.delete(validatedIndexes.keys().next().value!);
}

function isSameFileVersion(current: Stats, expected: Stats): boolean {
  return current.size === expected.size && current.ino === expected.ino && current.dev === expected.dev &&
    current.mtimeMs === expected.mtimeMs && current.ctimeMs === expected.ctimeMs;
}

async function readStableManifestJson(manifestPath: string, info: Stats): Promise<unknown> {
  if (info.size > LMU_OPPONENT_INDEX_MAX_METADATA_BYTES) {
    throw new LmuOpponentIndexError("INDEX_CORRUPT", `Opponent index metadata exceeds ${METADATA_LIMIT_MIB} MiB limit`);
  }
  try {
    const bytes = await readBoundedFile(manifestPath, LMU_OPPONENT_INDEX_MAX_METADATA_BYTES, info.size);
    const current = await lstat(manifestPath);
    if (bytes.length !== info.size || current.isSymbolicLink() || !isSameFileVersion(current, info)) {
      throw new Error("Opponent index manifest changed during read");
    }
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new LmuOpponentIndexError("INDEX_CORRUPT", "Opponent index manifest is not valid stable JSON");
  }
}

function parseCompatibleManifest(raw: unknown): LmuOpponentIndexManifest {
  if (typeof raw !== "object" || raw === null) throw new LmuOpponentIndexError("INDEX_CORRUPT", "Opponent index manifest must be an object");
  const versions = raw as { schemaVersion?: unknown; algorithmVersion?: unknown };
  if (versions.schemaVersion !== LMU_OPPONENT_INDEX_SCHEMA_VERSION || versions.algorithmVersion !== LMU_OPPONENT_INDEX_ALGORITHM_VERSION) {
    throw new LmuOpponentIndexError("INDEX_INCOMPATIBLE", "Opponent index schema or algorithm version is incompatible");
  }
  try {
    return parseLmuOpponentIndexManifest(raw);
  } catch {
    throw new LmuOpponentIndexError("INDEX_CORRUPT", "Opponent index manifest failed schema validation");
  }
}

async function loadPublishedManifest(
  publicationPath: string,
  expected: ExpectedLmuOpponentSource,
): Promise<LmuOpponentIndex> {
  const { manifestPath, info } = await statPublishedManifest(publicationPath);
  const manifest = parseCompatibleManifest(await readStableManifestJson(manifestPath, info));
  if (manifest.sourceRevision !== expected.sourceRevision ||
      !sameDependencies(manifest.sourceDependencies, expected.sourceDependencies)) {
    throw new LmuOpponentIndexError("SOURCE_CHANGED", "Opponent index source identity does not match current source");
  }
  return { publicationPath: manifestPath, manifest };
}

export async function readLmuOpponentIndex(
  publicationPath: string,
  expected: ExpectedLmuOpponentSource,
): Promise<LmuOpponentIndex> {
  const index = await loadPublishedManifest(publicationPath, expected);
  await assertDependenciesCurrent(expected.sourceDependencies);
  return index;
}

/** Points a published index at re-encoded source files. The caller guarantees their decoded content is unchanged. */
export async function rebindLmuOpponentIndex(
  publicationPath: string,
  previous: ExpectedLmuOpponentSource,
  sourceDependencies: readonly LmuOpponentIndexSourceDependency[],
): Promise<void> {
  const { publicationPath: manifestPath, manifest } = await loadPublishedManifest(publicationPath, previous);
  const publicationDirectory = dirname(manifestPath);
  const stagingDirectory = join(dirname(publicationDirectory), `${STAGING_PREFIX}${randomUUID()}`);
  await mkdir(stagingDirectory);
  try {
    const stagedPath = join(stagingDirectory, INDEX_FILE_NAME);
    const handle = await open(stagedPath, "wx");
    try {
      await writeAll(handle, jsonBytes(storedLmuOpponentIndexManifest({ ...manifest, sourceDependencies })));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await replaceFile(stagedPath, manifestPath);
    await syncDirectory(publicationDirectory);
  } finally {
    await tryRemove(stagingDirectory);
  }
}

export function readLmuOpponentCatalogSummary(
  index: LmuOpponentIndex,
  playerLapId: number,
): { laps: OpponentLapSummary[]; sessions: OpponentSessionSummary[] } {
  const playerFacts = index.manifest.playerLapFacts.find((facts) => facts.playerLapId === playerLapId);
  if (!playerFacts) throw new LmuOpponentIndexError("PLAYER_FACTS_NOT_FOUND", "Opponent index has no facts for this player lap");
  const laps = sortLmuOpponentSummaryFacts(index.manifest.summaries)
    .map((facts) => summarizeLmuOpponentSummaryFacts(facts, playerFacts.comparableChannelIds));
  return { laps, sessions: groupLmuOpponentSessions(laps) };
}

const corruptArtifact = (message: string) => new LmuOpponentIndexError("ARTIFACT_CORRUPT", message);

async function assertPlainDirectory(path: string): Promise<void> {
  const link = await lstat(path).catch(() => null);
  if (!link?.isDirectory() || link.isSymbolicLink()) throw corruptArtifact("Opponent publication directory is unavailable");
}

/** Reads and decodes one lap file. The handle is closed before decoding, so a removal can delete the file meanwhile. */
async function readArtifact<T extends { footer: { frameCount: number; segmentCount: number } }>(
  publicationPath: string,
  artifact: LmuOpponentLapArtifact,
  decode: (bytes: Buffer) => T,
): Promise<T> {
  const publicationDirectory = dirname(publicationPath);
  await assertPlainDirectory(publicationDirectory);
  const root = await realpath(publicationDirectory).catch(() => {
    throw corruptArtifact("Opponent publication directory is unavailable");
  });
  const path = resolve(root, artifact.file);
  const relativePath = relative(root, path);
  if (relativePath.replaceAll("\\", "/") !== artifact.file || relativePath.startsWith("..") || isAbsolute(relativePath)) {
    throw corruptArtifact("Opponent lap path escapes publication directory");
  }
  await assertPlainDirectory(dirname(path));
  const link = await lstat(path).catch(() => null);
  if (!link?.isFile() || link.isSymbolicLink() || link.size !== artifact.byteLength) throw corruptArtifact("Opponent lap file is unavailable");
  const resolved = await realpath(path).catch(() => null);
  if (resolved !== path) throw corruptArtifact("Opponent lap file resolves outside publication directory");
  const bytes = await readBoundedFile(resolved, LMU_OPPONENT_INDEX_MAX_ARTIFACT_BYTES, artifact.byteLength).catch(() => {
    throw corruptArtifact("Opponent lap file could not be read within size limit");
  });
  if (createHash("sha256").update(bytes).digest("hex") !== artifact.sha256) throw corruptArtifact("Opponent lap file hash mismatch");
  let decoded: T;
  try {
    decoded = decode(bytes);
  } catch (error) {
    throw corruptArtifact(error instanceof Error ? error.message : "Opponent lap file could not be decoded");
  }
  if (decoded.footer.frameCount !== artifact.frameCount || decoded.footer.segmentCount !== artifact.segmentCount) {
    throw corruptArtifact("Opponent lap file disagrees with its index");
  }
  return decoded;
}

/** Reads the one file that holds this opponent lap. */
export async function loadLmuOpponentInterval(
  index: LmuOpponentIndex,
  opponentLapId: string,
): Promise<LmuOpponentLoadedInterval> {
  const interval = index.manifest.intervals.find((entry) => entry.opponentLapId === opponentLapId);
  if (!interval) throw new LmuOpponentIndexError("INDEX_NOT_FOUND", "Opponent lap is not present in index");
  const { artifact, sessionKey, vehicleId, incarnation, lapNumber, startSequence, endSequence, coverage, validity } = interval;
  const { header, footer, frames } = await readArtifact(index.publicationPath, artifact, decodeLmuOpponentLapBin);
  const start = { opponentLapId, sessionKey, vehicleId, incarnation, lapNumber, startSequence };
  const end = { endSequence, coverage, validity };
  if (!isDeepStrictEqual(header, { sourceRevision: index.manifest.sourceRevision, ...start }) ||
      !isDeepStrictEqual(footer, { ...end, frameCount: artifact.frameCount, segmentCount: artifact.segmentCount })) {
    throw corruptArtifact("Opponent lap file disagrees with its index");
  }
  const stats: LmuOpponentIntervalReadStats = { artifactsRead: 1, bytesRead: artifact.byteLength, framesDecoded: footer.frameCount };
  recordLmuOpponentIndexMetrics(stats);
  return { ...start, ...end, frames, stats };
}

/** The player's scoring rows for one player lap; the player's own capture does not hold them. */
export async function loadLmuPlayerScoringRows(index: LmuOpponentIndex, playerLapId: number): Promise<readonly LmuPlayerScoringRow[]> {
  const facts = index.manifest.playerLapFacts.find((entry) => entry.playerLapId === playerLapId);
  if (!facts) throw new LmuOpponentIndexError("PLAYER_FACTS_NOT_FOUND", "Player lap facts are not present in index");
  if (!facts.artifact) return [];
  const { header, rows } = await readArtifact(index.publicationPath, facts.artifact, decodeLmuPlayerLapBin);
  if (header.playerLapId !== playerLapId || header.sourceRevision !== index.manifest.sourceRevision) {
    throw corruptArtifact("Player lap file disagrees with its index");
  }
  recordLmuOpponentIndexMetrics({ playerArtifactsRead: 1, bytesRead: facts.artifact.byteLength });
  return rows;
}

export async function invalidateLmuOpponentIndex(publicationPath: string): Promise<void> {
  const manifestPath = resolve(publicationPath);
  const publicationDirectory = dirname(manifestPath);
  if (basename(manifestPath) !== INDEX_FILE_NAME || !basename(publicationDirectory).startsWith(PUBLICATION_PREFIX)) {
    throw new LmuOpponentIndexError("INDEX_NOT_FOUND", "Opponent publication path must name a published index.json");
  }
  const publicationInfo = await lstat(publicationDirectory).catch((error) => {
    if (asErrno(error).code === "ENOENT") return null;
    throw error;
  });
  if (!publicationInfo) return;
  if (!publicationInfo.isDirectory() || publicationInfo.isSymbolicLink()) {
    throw new LmuOpponentIndexError("INDEX_NOT_FOUND", "Opponent publication directory is unavailable");
  }
  const quarantinePath = join(dirname(publicationDirectory), `${INVALIDATED_PREFIX}${randomUUID()}`);
  try {
    await rename(publicationDirectory, quarantinePath);
  } catch (error) {
    if (asErrno(error).code === "ENOENT") return;
    throw error;
  }
  await rm(quarantinePath, { recursive: true, force: true });
}

export async function cleanupLmuOpponentIndexStaging(indexRoot: string): Promise<string[]> {
  const root = resolve(indexRoot);
  const rootInfo = await lstat(root).catch((error) => {
    if (asErrno(error).code === "ENOENT") return null;
    throw error;
  });
  if (!rootInfo) return [];
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new LmuOpponentIndexError("INDEX_CORRUPT", "Opponent index root is not a managed directory");
  }
  const entries = await readdir(root, { withFileTypes: true });
  const removed: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(STAGING_PREFIX)) continue;
    const path = join(root, entry.name);
    const info = await lstat(path).catch(() => null);
    if (!info?.isDirectory() || info.isSymbolicLink()) continue;
    await rm(path, { recursive: true, force: true });
    removed.push(path);
  }
  return removed;
}

function artifactKind(root: string, path: string): LmuOpponentIndexArtifact["kind"] {
  const artifactPath = relative(root, path);
  if (artifactPath === "state.json") return "state";
  const directory = artifactPath.split(sep, 1)[0]!;
  if (directory.startsWith(PUBLICATION_PREFIX)) return "publication";
  if (directory.startsWith(STAGING_PREFIX)) return "staging";
  if (directory.startsWith(INVALIDATED_PREFIX)) return "invalidated";
  return "other";
}

async function collectIndexArtifacts(root: string, directory: string): Promise<LmuOpponentIndexArtifact[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const artifacts: LmuOpponentIndexArtifact[] = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      artifacts.push(...await collectIndexArtifacts(root, path));
    } else if (entry.isFile()) {
      const info = await lstat(path).catch(() => null);
      if (info?.isFile() && !info.isSymbolicLink()) {
        artifacts.push({ path, kind: artifactKind(root, path), bytes: info.size });
      }
    }
  }
  return artifacts;
}

export async function inventoryLmuOpponentIndex(indexRoot: string): Promise<LmuOpponentIndexInventory> {
  const rootPath = resolve(indexRoot);
  const rootInfo = await lstat(rootPath).catch((error) => {
    if (asErrno(error).code === "ENOENT") return null;
    throw error;
  });
  if (!rootInfo) return { rootPath, artifacts: [], totalBytes: 0 };
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new LmuOpponentIndexError("INDEX_CORRUPT", "Opponent index root is not a managed directory");
  }
  const artifacts = await collectIndexArtifacts(rootPath, rootPath);
  return { rootPath, artifacts, totalBytes: artifacts.reduce((sum, artifact) => sum + artifact.bytes, 0) };
}
