/**
 * Dump-mode only: wraps the production Kunos reader and extends each page it
 * returns with the rest of the mapped page, so `.riqdump` files hold every byte
 * the game exposes. The prefix is the production reader's buffer untouched;
 * only the tail beyond the decoded layout comes from an independent tap.
 */
import { RawSectionTap } from "@raceiq/game-sdk/session-capture/raw-section-tap";
import type { IRealtimeKunosMemoryReader } from "./memory-reader";

type PageKey = "physics" | "graphics" | "staticData";
const PAGES: readonly PageKey[] = ["physics", "graphics", "staticData"];

export interface KunosMappingNames {
  physics: string;
  graphics: string;
  staticData: string;
}

class KunosRawDumpReader implements IRealtimeKunosMemoryReader {
  private readonly taps: Record<PageKey, RawSectionTap>;
  // Same source buffer → same extended buffer, so identity-based change checks keep working.
  private readonly last: Record<PageKey, { source: Buffer; extended: Buffer } | null> = { physics: null, graphics: null, staticData: null };

  private readonly inner: IRealtimeKunosMemoryReader;

  constructor(inner: IRealtimeKunosMemoryReader, names: KunosMappingNames) {
    this.inner = inner;
    this.taps = { physics: new RawSectionTap(names.physics), graphics: new RawSectionTap(names.graphics), staticData: new RawSectionTap(names.staticData) };
  }

  start(): void {
    this.inner.start();
  }

  async stop(): Promise<void> {
    for (const page of PAGES) {
      this.taps[page].close();
      this.last[page] = null;
    }
    await this.inner.stop();
  }

  getDebugBuffers(): { physics: Buffer; graphics: Buffer; staticData: Buffer } | null {
    return this.inner.getDebugBuffers();
  }

  getLatestBuffers(): { physics: Buffer | null; graphics: Buffer | null; staticData: Buffer | null } {
    const buffers = this.inner.getLatestBuffers();
    return {
      physics: this.extend("physics", buffers.physics),
      graphics: this.extend("graphics", buffers.graphics),
      staticData: this.extend("staticData", buffers.staticData),
    };
  }

  private extend(page: PageKey, source: Buffer | null): Buffer | null {
    if (!source) return source;
    const cached = this.last[page];
    if (cached?.source === source) return cached.extended;
    const tap = this.taps[page];
    const tail = tap.connect() && tap.size > source.length ? tap.copy(source.length) : null;
    const extended = tail ? Buffer.concat([source, tail]) : source;
    this.last[page] = { source, extended };
    return extended;
  }
}

/** Returns `reader` unchanged unless dump recording is on. */
export function withKunosRawDumpTap(recording: boolean, reader: IRealtimeKunosMemoryReader, names: KunosMappingNames): IRealtimeKunosMemoryReader {
  return recording ? new KunosRawDumpReader(reader, names) : reader;
}
