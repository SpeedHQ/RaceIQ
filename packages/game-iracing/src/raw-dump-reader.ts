/**
 * Dump-mode only: wraps the unchanged production SDK reader and, per poll,
 * also copies the raw irsdk shared memory into the dump. The wrapped reader's
 * snapshots are returned untouched.
 */
import {
  IRACING_RAW_RECORD_HEADER,
  IRACING_RAW_RECORD_ROW,
  IRACING_RAW_RECORD_SESSION_INFO,
  IRACING_RAW_RECORD_VARIABLE_HEADERS,
} from "@raceiq/capture-formats/iracing/raw-dump";
import type { IRacingRecorder } from "./recorder";
import type { IRacingFrameReader } from "./source";
import type { IRacingSdkSnapshot } from "./sdk-reader";

export const IRACING_MEMORY_MAP_NAME = "Local\\IRSDKMemMapFileName";
const HEADER_SIZE = 112;
const VAR_HEADER_SIZE = 144;
const MAX_BUFFERS = 4;

/** Raw memory view; satisfied by RawSectionTap. */
export interface IRacingRawMemoryTap {
  connect(): boolean;
  readonly size: number;
  copy(offset?: number, length?: number): Buffer | null;
  close(): void;
}

interface HeaderLayout {
  sessionInfoUpdate: number;
  sessionInfoLength: number;
  sessionInfoOffset: number;
  variableCount: number;
  variableHeaderOffset: number;
  bufferLength: number;
  newestTick: number;
  newestOffset: number;
  newestSlot: number;
}

/** Decodes the irsdk header; null while the SDK is not ready or the layout is unusable. */
function parseHeaderLayout(header: Buffer): HeaderLayout | null {
  if (header.readInt32LE(0) <= 0 || (header.readInt32LE(4) & 1) === 0) return null;
  const variableCount = header.readInt32LE(24);
  const bufferCount = Math.min(Math.max(header.readInt32LE(32), 0), MAX_BUFFERS);
  const bufferLength = header.readInt32LE(36);
  if (bufferCount === 0 || bufferLength <= 0 || variableCount <= 0) return null;

  let newestTick = -1;
  let newestOffset = 0;
  let newestSlot = 0;
  for (let index = 0; index < bufferCount; index++) {
    const tick = header.readInt32LE(48 + index * 16);
    if (tick > newestTick) {
      newestTick = tick;
      newestOffset = header.readInt32LE(52 + index * 16);
      newestSlot = index;
    }
  }
  return {
    sessionInfoUpdate: header.readInt32LE(12),
    sessionInfoLength: header.readInt32LE(16),
    sessionInfoOffset: header.readInt32LE(20),
    variableCount,
    variableHeaderOffset: header.readInt32LE(28),
    bufferLength,
    newestTick,
    newestOffset,
    newestSlot,
  };
}

export class IRacingRawDumpReader implements IRacingFrameReader {
  private lastTick: number | null = null;
  private tableSignature = "";
  private sessionInfoUpdate: number | null = null;

  constructor(
    private readonly inner: IRacingFrameReader,
    private readonly recorder: Pick<IRacingRecorder, "writeRaw" | "recording">,
    private readonly tap: IRacingRawMemoryTap,
  ) {}

  start(): void {
    this.inner.start();
  }

  async stop(): Promise<void> {
    try {
      await this.inner.stop();
    } finally {
      this.tap.close();
      this.lastTick = null;
      this.tableSignature = "";
      this.sessionInfoUpdate = null;
    }
  }

  readLatest(): IRacingSdkSnapshot | null {
    const snapshot = this.inner.readLatest();
    try {
      this.captureRaw();
    } catch (error) {
      console.error("[iRacing dump] raw capture failed:", error instanceof Error ? error.message : error);
    }
    return snapshot;
  }

  private captureRaw(): void {
    if (!this.recorder.recording || !this.tap.connect()) return;
    const wallMs = Date.now();
    const monoMs = performance.now();
    const header = this.tap.copy(0, HEADER_SIZE);
    const layout = header ? parseHeaderLayout(header) : null;
    if (!header || !layout) return;
    const { newestTick, newestOffset, newestSlot } = layout;
    if (newestTick === this.lastTick) return;

    const { sessionInfoUpdate, sessionInfoLength, sessionInfoOffset, variableCount, variableHeaderOffset, bufferLength } = layout;
    const signature = `${variableCount}:${variableHeaderOffset}:${bufferLength}`;
    const needHeaders = signature !== this.tableSignature;
    const needSessionInfo = sessionInfoUpdate !== this.sessionInfoUpdate;
    const variableHeaders = needHeaders ? this.tap.copy(variableHeaderOffset, variableCount * VAR_HEADER_SIZE) : null;
    const sessionInfo = needSessionInfo ? this.tap.copy(sessionInfoOffset, sessionInfoLength) : null;
    // A failed metadata copy must not leave rows in the dump without the records that decode them; retry next poll.
    if ((needHeaders && !variableHeaders) || (needSessionInfo && !sessionInfo)) return;
    const row = this.tap.copy(newestOffset, bufferLength);
    const after = this.tap.copy(0, HEADER_SIZE);
    // Torn read: the SDK replaced the YAML or recycled the row's slot (its tick changed) while copying; retry next poll.
    if (!row || !after || after.readInt32LE(12) !== sessionInfoUpdate || after.readInt32LE(48 + newestSlot * 16) !== newestTick) return;

    const write = (type: number, body: Buffer, lead?: Buffer) => this.recorder.writeRaw(type, wallMs, monoMs, body, lead);
    if (variableHeaders || sessionInfo) write(IRACING_RAW_RECORD_HEADER, header);
    if (variableHeaders) {
      write(IRACING_RAW_RECORD_VARIABLE_HEADERS, variableHeaders);
      this.tableSignature = signature;
    }
    if (sessionInfo) {
      const update = Buffer.allocUnsafe(4);
      update.writeInt32LE(sessionInfoUpdate, 0);
      write(IRACING_RAW_RECORD_SESSION_INFO, sessionInfo, update);
      this.sessionInfoUpdate = sessionInfoUpdate;
    }
    const tick = Buffer.allocUnsafe(4);
    tick.writeInt32LE(newestTick, 0);
    write(IRACING_RAW_RECORD_ROW, row, tick);
    this.lastTick = newestTick;
  }
}
