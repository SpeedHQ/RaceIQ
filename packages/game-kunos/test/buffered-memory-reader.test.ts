import { describe, expect, test } from "bun:test";
import { BufferedKunosMemoryReader } from "../src/buffered-memory-reader";

interface ReaderInternals {
  _graphics: { handle: number; view: number; size: number } | null;
  _static: { handle: number; view: number; size: number } | null;
  _graphicsBuffer: Buffer | null;
  _readMapped(mapped: { view: number; size: number }): Buffer;
  _refreshStatic(): void;
}

const GRAPHICS_VIEW = 1;
const STATIC_VIEW = 2;

function attachedReader(sessionIdOffset: number | null) {
  const reader = new BufferedKunosMemoryReader({
    physicsSize: 8, graphicsSize: 8, staticSize: 8,
    physicsName: "p", graphicsName: "g", staticName: "s",
    sessionIdOffset, logPrefix: "Test",
  });
  const internals = reader as unknown as ReaderInternals;
  internals._graphics = { handle: 0, view: GRAPHICS_VIEW, size: 8 };
  internals._static = { handle: 0, view: STATIC_VIEW, size: 8 };
  let graphicsTick = 0;
  let sessionId = 1;
  let staticReads = 0;
  let graphicsReads = 0;
  internals._readMapped = (mapped) => {
    const page = Buffer.alloc(8);
    if (mapped.view === GRAPHICS_VIEW) {
      graphicsReads++;
      page.writeInt32LE(++graphicsTick, 0);
      page.writeInt32LE(sessionId, 4);
    } else {
      staticReads++;
    }
    return page;
  };
  return {
    reader, internals,
    setSession: (id: number) => { sessionId = id; },
    counts: () => ({ graphicsReads, staticReads }),
  };
}

describe("BufferedKunosMemoryReader", () => {
  test("every poll returns the newest graphics page without skipping any", () => {
    const { reader } = attachedReader(4);
    const ticks = Array.from({ length: 5 }, () => reader.getLatestBuffers().graphics!.readInt32LE(0));
    expect(ticks).toEqual([1, 2, 3, 4, 5]);
  });

  test("polling never reads the static page; its own refresh does so only when the session changes", () => {
    const { reader, internals, setSession, counts } = attachedReader(4);
    for (let poll = 0; poll < 4; poll++) reader.getLatestBuffers();
    expect(counts().staticReads).toBe(0);
    expect(reader.getLatestBuffers().staticData).toBeNull();

    internals._refreshStatic();
    expect(counts().staticReads).toBe(1);
    internals._refreshStatic();
    internals._refreshStatic();
    expect(counts().staticReads).toBe(1);

    setSession(2);
    reader.getLatestBuffers();
    expect(counts().staticReads).toBe(1);
    internals._refreshStatic();
    expect(counts().staticReads).toBe(2);
    expect(reader.getLatestBuffers().staticData).not.toBeNull();
  });
});
