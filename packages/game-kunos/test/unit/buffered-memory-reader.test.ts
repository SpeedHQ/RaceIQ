import { describe, expect, test } from "bun:test";
import { BufferedKunosMemoryReader } from "../../src/buffered-memory-reader";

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

/** A running reader over a fake kernel32; `missing` names have no mapping, `unmappable` handles no view. */
function connectingReader({ missing = [], unmappable = [] }: { missing?: string[]; unmappable?: number[] }) {
  const reader = new BufferedKunosMemoryReader({
    physicsSize: 8, graphicsSize: 8, staticSize: 8,
    physicsName: "p", graphicsName: "g", staticName: "s",
    sessionIdOffset: null, logPrefix: "Test",
  });
  const closed: number[] = [];
  let pollingStarts = 0;
  const internals = reader as unknown as Record<string, unknown> & { _connected: boolean; _tryConnect(): void };
  internals._running = true;
  internals._ffiPtr = (buf: Buffer) => buf;
  internals._startPolling = () => { pollingStarts++; };
  internals._kernel32 = {
    symbols: {
      OpenFileMappingW: (_access: number, _inherit: boolean, name: Buffer) => {
        const mapping = name.toString("utf16le").replace("\0", "");
        return missing.includes(mapping) ? 0 : ["p", "g", "s"].indexOf(mapping) + 1;
      },
      MapViewOfFile: (handle: number) => unmappable.includes(handle) ? 0 : handle * 10,
      VirtualQuery: (_view: number, info: Buffer) => { info.writeBigUInt64LE(4096n, 24); return info.length; },
      CloseHandle: (handle: number) => { closed.push(handle); },
    },
  };
  return { internals, closed, pollingStarts: () => pollingStarts };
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

  test("connects by mapping each page to its own name and size", () => {
    const { internals, closed, pollingStarts } = connectingReader({});
    internals._tryConnect();
    expect(internals._connected).toBe(true);
    expect(internals).toMatchObject({
      _physics: { handle: 1, view: 10, size: 8, readableBytes: 8 },
      _graphics: { handle: 2, view: 20, size: 8, readableBytes: 8 },
      _static: { handle: 3, view: 30, size: 8, readableBytes: 8 },
    });
    expect(closed).toEqual([]);
    expect(pollingStarts()).toBe(1);
  });

  test("stays disconnected while a page is missing, and closes every handle when a view fails", () => {
    const absent = connectingReader({ missing: ["g"] });
    absent.internals._tryConnect();
    expect(absent.internals._connected).toBe(false);
    expect(absent.pollingStarts()).toBe(0);

    const unviewable = connectingReader({ unmappable: [2] });
    unviewable.internals._tryConnect();
    expect(unviewable.internals._connected).toBe(false);
    expect(unviewable.closed).toEqual([1, 2, 3]);
    expect(unviewable.pollingStarts()).toBe(0);
  });

  test("copies only the mapped region and zero-fills the rest of an older, smaller section", () => {
    const reader = new BufferedKunosMemoryReader({
      physicsSize: 8, graphicsSize: 8, staticSize: 8,
      physicsName: "p", graphicsName: "g", staticName: "s",
      sessionIdOffset: null, logPrefix: "Test",
    });
    const copied: number[] = [];
    const internals = reader as unknown as ReaderInternals & { _kernel32: unknown; _ffiPtr: unknown };
    internals._kernel32 = {
      symbols: {
        RtlCopyMemory: (dest: Buffer, _view: number, bytes: number) => {
          copied.push(bytes);
          dest.fill(0xff, 0, bytes);
        },
      },
    };
    internals._ffiPtr = (buf: Buffer) => buf;
    const page = internals._readMapped({ view: 1, size: 8, readableBytes: 5 } as never);
    expect(copied).toEqual([5]);
    expect([...page]).toEqual([255, 255, 255, 255, 255, 0, 0, 0]);
  });
});
