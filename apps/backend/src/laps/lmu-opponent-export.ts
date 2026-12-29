/** Opponent data in LMU lap archives: selected opponent context and companion frames paired with exported primaries. */
import { iterateSessionCaptureRecordsFromSource } from "@raceiq/backend-core/session-capture/source-loader";
import { getLmuOpponentLapForExport } from "@raceiq/backend-core/lap-analysis/lmu-opponent-laps";
import { getLMUPartitionKey, partitionLMUSourceFrame } from "@raceiq/capture-formats/lmu/partition";
import { isLMUPartitionPrimary } from "@raceiq/capture-formats/lmu/partition-format";
import { decodeLMUSourceFrame } from "@raceiq/capture-formats/lmu/source-frame";
import {
  encodeFrameLength,
  encodeMetaFrame,
  encodeParserBootstrapFrame,
  encodeSegmentBoundaryFrame,
  encodeSegmentContextEndFrame,
  encodeSegmentContextFrame,
  iterateSessionCaptureRecords,
  type SessionCaptureRecord,
} from "@raceiq/capture-formats/session/framing";
import { decodeLmuSparseFrame, isLmuSparseFrame } from "@raceiq/capture-formats/session/lmu-sparse";

/** Companion frames keyed by the partition key of their primary frame. */
export type LmuCompanions = Map<string, { frame: Buffer; timestamp: number | undefined }>;

function lmuCaptureIdentity(sourceFrame: Buffer) {
  return decodeLMUSourceFrame(sourceFrame)?.lmuContext?.key ?? null;
}

function acquisitionKey(identity: { sessionKey: string; captureSequence: string }): string {
  return JSON.stringify([identity.sessionKey, identity.captureSequence]);
}

export function lmuAcquisitionKey(sourceFrame: Buffer): string | null {
  const identity = lmuCaptureIdentity(sourceFrame);
  return identity ? acquisitionKey(identity) : null;
}

function compareSequences(a: bigint, b: bigint): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** Restores the sparse frames of one capture; each depends on the primary frame directly before it. */
class SparseFrameRestorer {
  private previousPrimary: Buffer | null = null;
  private readonly lostCheckpointMessage: string;

  constructor(lostCheckpointMessage: string) {
    this.lostCheckpointMessage = lostCheckpointMessage;
  }

  /** The full frame, or null when the record is not a frame. */
  restore(record: SessionCaptureRecord): Buffer | null {
    if (record.kind === "segment-boundary") this.previousPrimary = null;
    if (record.kind !== "frame") return null;
    const frame = isLmuSparseFrame(record.frame) ? this.decodeSparse(record.frame) : record.frame;
    this.previousPrimary = isLMUPartitionPrimary(frame) ? frame : null;
    return frame;
  }

  /** The full frame, or null when the record is not a primary frame. */
  restorePrimary(record: SessionCaptureRecord): Buffer | null {
    return this.restore(record) && this.previousPrimary;
  }

  private decodeSparse(frame: Buffer): Buffer {
    if (!this.previousPrimary) throw new Error(this.lostCheckpointMessage);
    return decodeLmuSparseFrame(frame, this.previousPrimary);
  }
}

export type SelectedOpponent = Awaited<ReturnType<typeof loadSelectedOpponent>>;

export async function loadSelectedOpponent(
  playerLapId: number,
  playerSessionId: number | undefined,
  options: { opponentLap: string; opponentRevision: string },
) {
  const { interval } = await getLmuOpponentLapForExport(playerLapId, options.opponentLap, options.opponentRevision);
  const frames = interval.frames.map((frame) => {
    const partition = partitionLMUSourceFrame(frame.sourceFrame);
    if (!partition?.companion) throw new Error("Selected opponent interval contains an unpartitionable LMU frame");
    return { frame, primary: partition.primary, companion: partition.companion };
  });
  return { playerSessionId, sourceRevision: options.opponentRevision, interval, frames };
}

export function opponentLapMetadata({ interval, sourceRevision }: SelectedOpponent) {
  return {
    opponentLapId: interval.opponentLapId,
    sourceRevision,
    coverage: interval.coverage,
    frames: interval.frames.map((frame) => ({
      captureSequence: frame.captureSequence,
      frameTime: frame.frameTime,
      parserBootstrap: frame.parserBootstrap?.toString("base64") ?? null,
    })),
  };
}

/** Acquisitions the exported laps already carry, and the earliest one from the opponent's session. */
function exportedAcquisitions(segments: Buffer[], opponentSessionKey: string | undefined) {
  const keys = new Set<string>();
  let firstSequence: bigint | null = null;
  const frames = new SparseFrameRestorer("LMU opponent context lost its primary checkpoint");
  for (const record of iterateSessionCaptureRecords(Buffer.concat([encodeMetaFrame(), ...segments]))) {
    const frame = frames.restore(record);
    const identity = frame && lmuCaptureIdentity(frame);
    if (!identity) continue;
    keys.add(acquisitionKey(identity));
    if (identity.sessionKey !== opponentSessionKey) continue;
    const sequence = BigInt(identity.captureSequence);
    if (firstSequence === null || sequence < firstSequence) firstSequence = sequence;
  }
  return { keys, firstSequence };
}

/** The opponent frames the exported laps lack, in acquisition order. */
function missingOpponentFrames(frames: SelectedOpponent["frames"], exportedKeys: ReadonlySet<string>) {
  const missingFrames = new Map<string, SelectedOpponent["frames"][number] & { sequence: bigint }>();
  for (const { frame, primary, companion } of frames) {
    const identity = lmuCaptureIdentity(frame.sourceFrame);
    if (!identity) continue;
    const key = acquisitionKey(identity);
    if (exportedKeys.has(key)) continue;
    missingFrames.set(key, { frame, primary, companion, sequence: BigInt(identity.captureSequence) });
  }
  return [...missingFrames.values()].sort((a, b) =>
    a.frame.frameTime - b.frame.frameTime || compareSequences(a.sequence, b.sequence));
}

/** Surround the player's segments with the opponent frames they do not already carry. */
export function addOpponentContextSegments(segments: Buffer[], opponent: SelectedOpponent, companions: LmuCompanions): void {
  const firstFrame = opponent.frames[0];
  const opponentSessionKey = firstFrame && lmuCaptureIdentity(firstFrame.frame.sourceFrame)?.sessionKey;
  const { keys: exportedKeys, firstSequence } = exportedAcquisitions(segments, opponentSessionKey);

  const beforeContext: Buffer[] = [];
  const afterContext: Buffer[] = [];
  for (const { frame, primary, companion, sequence } of missingOpponentFrames(opponent.frames, exportedKeys)) {
    const partitionKey = getLMUPartitionKey(primary);
    if (partitionKey) companions.set(partitionKey, { frame: companion, timestamp: frame.frameTime });
    const context = firstSequence !== null && sequence < firstSequence ? beforeContext : afterContext;
    if (frame.parserBootstrap) context.push(encodeParserBootstrapFrame("lmu", frame.parserBootstrap));
    context.push(encodeSegmentContextFrame(), encodeFrameLength(primary.length, frame.frameTime), primary, encodeSegmentContextEndFrame());
  }
  if (beforeContext.length > 0) segments.unshift(Buffer.concat([encodeSegmentBoundaryFrame(), ...beforeContext]));
  if (afterContext.length > 0) segments.push(Buffer.concat([encodeSegmentBoundaryFrame(), ...afterContext]));
}

const LOST_EXPORT_CHECKPOINT = "LMU sparse export lost its primary checkpoint";

function primaryPartitionKeys(slice: Buffer): Set<string> {
  const keys = new Set<string>();
  const frames = new SparseFrameRestorer(LOST_EXPORT_CHECKPOINT);
  for (const record of iterateSessionCaptureRecords(slice)) {
    const primary = frames.restorePrimary(record);
    const key = primary && getLMUPartitionKey(primary);
    if (key) keys.add(key);
  }
  return keys;
}

/** Read the companion of every exported primary from the retained source recording. */
export async function loadSourceCompanions(
  slice: Buffer,
  source: { rawFile: string; source: string | null; carId: string; trackId: string },
  companions: LmuCompanions,
): Promise<void> {
  const pendingKeys = primaryPartitionKeys(slice);
  if (pendingKeys.size === 0) return;
  for await (const record of iterateSessionCaptureRecordsFromSource({ ...source, gameId: "lmu" }, { strict: true, allowLegacyFullFrames: true })) {
    if (record.kind !== "frame") continue;
    const partition = partitionLMUSourceFrame(record.frame);
    if (!partition?.companion) continue;
    const key = getLMUPartitionKey(partition.primary);
    if (!key || !pendingKeys.has(key)) continue;
    companions.set(key, { frame: partition.companion, timestamp: record.frameTimeMs });
    pendingKeys.delete(key);
    if (pendingKeys.size === 0) break;
  }
}

/** Encode one companion per exported acquisition; empty when any exported primary has no companion. */
export function encodeCompanionRecords(slice: Buffer, companions: LmuCompanions): Buffer[] {
  const companionByAcquisition = new Map<string, {
    frame: Buffer;
    timestamp: number | undefined;
    sessionKey: string;
    sequence: bigint;
  }>();
  const frames = new SparseFrameRestorer(LOST_EXPORT_CHECKPOINT);
  for (const record of iterateSessionCaptureRecords(slice)) {
    const primary = frames.restorePrimary(record);
    if (!primary || record.kind !== "frame") continue;
    const key = getLMUPartitionKey(primary);
    const companion = key ? companions.get(key) : undefined;
    if (!companion) return [];
    const identity = lmuCaptureIdentity(primary);
    if (!identity) break;
    companionByAcquisition.set(acquisitionKey(identity), {
      frame: companion.frame,
      timestamp: record.frameTimeMs,
      sessionKey: identity.sessionKey,
      sequence: BigInt(identity.captureSequence),
    });
  }
  const orderedCompanions = [...companionByAcquisition.values()].sort((a, b) =>
    (a.timestamp ?? 0) - (b.timestamp ?? 0) ||
    a.sessionKey.localeCompare(b.sessionKey) ||
    compareSequences(a.sequence, b.sequence));
  const records: Buffer[] = [];
  for (const { frame, timestamp } of orderedCompanions) records.push(encodeFrameLength(frame.length, timestamp), frame);
  return records;
}
