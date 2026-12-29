import { z } from "zod";
import type { OpponentSessionSummary } from "@raceiq/shared/racing/sessions/opponent-laps";
import type { LmuOpponentSummaryFacts } from "./lmu-opponent-summary";

/** Version 3 stores one independently readable file per opponent lap; version 2 stored shared frame blocks. */
export const LMU_OPPONENT_INDEX_SCHEMA_VERSION = 3;
export const LMU_OPPONENT_INDEX_ALGORITHM_VERSION = 4;
/** Limit on one lap file; the reader loads the stored file whole. */
export const LMU_OPPONENT_INDEX_MAX_ARTIFACT_BYTES = 1024 * 1024 * 1024;
/**
 * Bounds the `index.json` read allocation only; the count limits below bound what a manifest holds.
 * A 24-hour race with 60 cars produces roughly 200 MiB.
 */
export const LMU_OPPONENT_INDEX_MAX_METADATA_BYTES = 1024 * 1024 * 1024;
export const LMU_OPPONENT_INDEX_MAX_INTERVALS = 100_000;
const LMU_OPPONENT_INDEX_MAX_PLAYER_LAPS = 100_000;
const LMU_OPPONENT_INDEX_MAX_CHANNELS = 256;

export interface LmuOpponentIndexSourceDependency {
  role: string;
  path: string;
  dev: string;
  ino: string;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

export interface LmuOpponentPlayerChannelFacts {
  playerLapId: number;
  comparableChannelIds: readonly string[];
}

export interface LmuOpponentLapArtifact {
  /** Path below the publication directory. */
  file: string;
  byteLength: number;
  sha256: string;
  /** Distinct frame records. */
  frameCount: number;
  segmentCount: number;
}

interface LmuOpponentPlayerLapFacts extends LmuOpponentPlayerChannelFacts {
  /** The player's scoring rows; null when the recording held none for this lap. */
  artifact: LmuOpponentLapArtifact | null;
}

export interface LmuOpponentIndexInterval extends LmuOpponentSummaryFacts {
  startSequence: string;
  endSequence: string | null;
  artifact: LmuOpponentLapArtifact;
}

export interface LmuOpponentIndexManifest {
  schemaVersion: number;
  algorithmVersion: number;
  sourceRevision: string;
  sourceDependencies: readonly LmuOpponentIndexSourceDependency[];
  playerLapFacts: readonly LmuOpponentPlayerLapFacts[];
  summaries: readonly LmuOpponentSummaryFacts[];
  sessions: readonly OpponentSessionSummary[];
  intervals: readonly LmuOpponentIndexInterval[];
}

const decimal = /^(0|[1-9][0-9]{0,39})$/;
export const captureSequenceSchema = z.string().regex(decimal);
const nonNegativeInteger = z.number().int().safe().nonnegative();
const timestampSchema = z.discriminatedUnion("domain", [
  z.object({ domain: z.literal("monotonic"), nanoseconds: z.string().regex(decimal) }).strict(),
  z.object({ domain: z.literal("session"), milliseconds: z.number().finite().nonnegative() }).strict(),
  z.object({ domain: z.literal("wall-clock"), milliseconds: z.number().finite().nonnegative() }).strict(),
]);
const resolvedNumberWireSchema = z.object({
  semanticId: z.string().min(1).max(256),
  value: z.number().finite().nullable(),
  unit: z.string().nullable(),
  mappingStatus: z.enum(["direct", "normalized", "derived", "simplified", "unavailable"]),
  state: z.enum(["ok", "missing", "stale", "invalid", "not-applicable", "error"]),
  confidence: z.number().finite().nullable(),
  freshness: z.enum(["fresh", "stale", "unknown"]),
  confidenceComponents: z.object({
    semanticFidelity: z.number().finite().min(0).max(1),
    freshness: z.number().finite().min(0).max(1).nullable(),
    inputCompleteness: z.number().finite().min(0).max(1),
    derivationReliability: z.number().finite().min(0).max(1).optional(),
  }).strict(),
  provenance: z.object({
    simulator: z.string().min(1), parserId: z.string().min(1), parserVersion: z.string().min(1),
    resolverVersion: z.string().min(1), catalogVersion: z.string().min(1), catalogHash: z.string().min(1),
    sourceChannel: z.string().optional(), sourceUnit: z.string().optional(),
    observedAt: timestampSchema,
    sourceObservation: z.object({ timestamp: timestampSchema, updateSequence: z.string().regex(decimal) }).strict().optional(),
    derivation: z.object({ id: z.string(), version: z.string(), codeHash: z.string() }).strict().optional(),
  }).passthrough(),
  schemaVersion: z.string().min(1),
  limitations: z.array(z.string()).max(32),
}).passthrough();
const opponentIdentityShape = {
  sessionKey: z.string().min(1).max(2048),
  vehicleId: nonNegativeInteger,
  incarnation: nonNegativeInteger,
  driverName: z.string().nullable(),
  carName: z.string().nullable(),
  className: z.string().nullable(),
};
const summaryFactsSchema = z.object({
  opponentLapId: z.string().regex(/^[0-9a-f]{64}$/),
  ...opponentIdentityShape,
  lapNumber: z.number().finite().nullable(),
  coverage: z.enum(["complete", "partial"]),
  validity: z.enum(["valid", "invalid", "unknown"]),
  lapTime: resolvedNumberWireSchema,
  sectors: z.array(z.object({ semanticId: z.string().min(1).max(256), duration: resolvedNumberWireSchema }).strict()).max(8),
  opponentNumericChannelIds: z.array(z.string().min(1).max(256)).max(LMU_OPPONENT_INDEX_MAX_CHANNELS),
}).strict();
const dependencySchema = z.object({
  role: z.string().min(1).max(64), path: z.string().min(1).max(4096),
  dev: z.string().max(128), ino: z.string().max(128), size: nonNegativeInteger,
  mtimeMs: z.number().finite(), ctimeMs: z.number().finite(),
}).strict();
const artifactSchema = (file: RegExp) => z.object({
  file: z.string().regex(file),
  byteLength: z.number().int().positive().max(LMU_OPPONENT_INDEX_MAX_ARTIFACT_BYTES),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  frameCount: z.number().int().safe().positive(),
  segmentCount: z.number().int().safe().positive(),
}).strict();
const playerFactsSchema = z.object({
  playerLapId: z.number().int().safe().positive(),
  comparableChannelIds: z.array(z.string().min(1).max(256)).max(LMU_OPPONENT_INDEX_MAX_CHANNELS),
  artifact: artifactSchema(/^player-laps\/[0-9]{8}\.bin$/).nullable(),
}).strict();
/** Stored interval: the lap facts live once, in the summary at the same position. */
const intervalSchema = z.object({
  opponentLapId: summaryFactsSchema.shape.opponentLapId,
  startSequence: captureSequenceSchema,
  endSequence: captureSequenceSchema.nullable(),
  artifact: artifactSchema(/^laps\/[0-9]{8}\.bin$/),
}).strict();
const sessionSchema = z.object({
  opponentSessionId: z.string().regex(/^[0-9a-f]{64}$/),
  ...opponentIdentityShape,
  lapIds: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(LMU_OPPONENT_INDEX_MAX_INTERVALS),
}).strict();

const manifestSchema = z.object({
  schemaVersion: z.literal(LMU_OPPONENT_INDEX_SCHEMA_VERSION),
  algorithmVersion: z.literal(LMU_OPPONENT_INDEX_ALGORITHM_VERSION),
  sourceRevision: z.string().min(1).max(512),
  sourceDependencies: z.array(dependencySchema).max(4096),
  playerLapFacts: z.array(playerFactsSchema).max(LMU_OPPONENT_INDEX_MAX_PLAYER_LAPS),
  summaries: z.array(summaryFactsSchema).max(LMU_OPPONENT_INDEX_MAX_INTERVALS),
  sessions: z.array(sessionSchema).max(LMU_OPPONENT_INDEX_MAX_INTERVALS),
  intervals: z.array(intervalSchema).max(LMU_OPPONENT_INDEX_MAX_INTERVALS),
}).strict().superRefine((manifest, context) => {
  const playerLapIds = new Set<number>();
  for (const facts of manifest.playerLapFacts) {
    if (playerLapIds.has(facts.playerLapId)) context.addIssue({ code: "custom", path: ["playerLapFacts"], message: "Duplicate player lap facts" });
    playerLapIds.add(facts.playerLapId);
    if (new Set(facts.comparableChannelIds).size !== facts.comparableChannelIds.length) {
      context.addIssue({ code: "custom", path: ["playerLapFacts"], message: "Duplicate comparable channel fact" });
    }
  }
  if (manifest.summaries.length !== manifest.intervals.length ||
      manifest.summaries.some((summary, index) => summary.opponentLapId !== manifest.intervals[index]?.opponentLapId)) {
    context.addIssue({ code: "custom", path: ["summaries"], message: "Summary and interval identity order mismatch" });
  }
  const files = [...manifest.intervals, ...manifest.playerLapFacts].flatMap(({ artifact }) => artifact ? [artifact.file] : []);
  if (new Set(files).size !== files.length) {
    context.addIssue({ code: "custom", path: ["intervals"], message: "Two laps share one file" });
  }
});

/** Validates a stored manifest and restores each interval's lap facts from its summary. */
export function parseLmuOpponentIndexManifest(value: unknown): LmuOpponentIndexManifest {
  const stored = manifestSchema.parse(value);
  return {
    ...stored,
    intervals: stored.intervals.map((interval, index) => ({ ...stored.summaries[index]!, ...interval })),
  } as LmuOpponentIndexManifest;
}

/** On-disk form of a manifest: intervals keep only what their summaries do not. */
export function storedLmuOpponentIndexManifest(manifest: LmuOpponentIndexManifest): object {
  return {
    ...manifest,
    intervals: manifest.intervals.map(({ opponentLapId, startSequence, endSequence, artifact }) =>
      ({ opponentLapId, startSequence, endSequence, artifact })),
  };
}
