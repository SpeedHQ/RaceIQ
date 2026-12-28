/**
 * Buffered Kunos memory reader.
 *
 * - Physics: buffered by a 300Hz timer (every ~3.3ms)
 * - Graphics: read on every TripletAssembler poll
 * - Static: refreshed by its own 60Hz timer on session change or validity polling
 *
 * TripletAssembler polls the latest buffers at up to 100Hz to create
 * deterministic triplets for processing.
 */

import type { IRealtimeKunosMemoryReader } from "./memory-reader";

interface MappedFile {
  handle: number;
  view: number;
  size: number;
  readableBytes?: number;
}

const MEMORY_BASIC_INFORMATION_SIZE = 48;
const MEMORY_BASIC_INFORMATION_REGION_SIZE_OFFSET = 24;

/**
 * Shared-memory page layout, mapping names, and session detection for a
 * Kunos game. ACC and AC Evo use the same transport with distinct mappings
 * and layouts.
 */
export interface BufferedReaderOptions {
  physicsSize: number;
  graphicsSize: number;
  staticSize: number;
  physicsName: string;
  graphicsName: string;
  staticName: string;
  /** Graphics field whose transitions require an immediate static-page refresh. Null enables validity polling. */
  sessionIdOffset: number | null;
  /**
   * Predicate that returns true once the static page contains real data.
   * Only used when sessionIdOffset is null: the static page is re-read every
   * graphics tick until this passes (the game may not have populated it yet
   * when we attach, e.g. RaceIQ connects while the game is still in menus).
   * Omit to treat the first read as valid (legacy read-once behavior).
   */
  staticValid?: (buf: Buffer) => boolean;
  /**
   * Refresh even when the graphics field is unchanged. With a null offset,
   * the interval defaults to 1000ms once the static page is valid.
   */
  staticRefreshMs?: number;
  /** Log prefix for diagnostics. */
  logPrefix: string;
}

export class BufferedKunosMemoryReader implements IRealtimeKunosMemoryReader {
  private _physics: MappedFile | null = null;
  private _graphics: MappedFile | null = null;
  private _static: MappedFile | null = null;

  // Buffered data
  private _physicsBuffer: Buffer | null = null;
  private _graphicsBuffer: Buffer | null = null;
  private _staticBuffer: Buffer | null = null;

  // Poll timers
  private _physicsTimer: ReturnType<typeof setInterval> | null = null; // 300Hz
  private _staticTimer: ReturnType<typeof setInterval> | null = null; // 60Hz
  private _retryTimer: ReturnType<typeof setInterval> | null = null;

  private _running = false;
  private _connected = false;
  private _kernel32: any = null;
  private _ffiPtr: ((buf: Buffer) => unknown) | null = null;
  // Session detection for smart static re-reading
  private _lastSessionId: number | null = null;
  // Static page validity tracking (sessionIdOffset === null path)
  private _staticEverValid = false;
  private _lastStaticReadAt = 0;

  private readonly _opts: BufferedReaderOptions;

  constructor(opts: BufferedReaderOptions) {
    this._opts = opts;
  }

  getDebugBuffers(): { physics: Buffer; graphics: Buffer; staticData: Buffer } | null {
    if (!this._physicsBuffer || !this._graphicsBuffer || !this._staticBuffer) {
      return null;
    }
    return {
      physics: this._physicsBuffer,
      graphics: this._graphicsBuffer,
      staticData: this._staticBuffer,
    };
  }

  start(): void {
    if (this._running) return;
    this._running = true;
    this._tryConnect();

    // Retry connection every 10s
    if (!this._retryTimer) {
      this._retryTimer = setInterval(() => {
        if (!this._connected) this._tryConnect();
      }, 10000);
    }
  }

  async stop(): Promise<void> {
    this._running = false;
    this._disconnect();

    if (this._physicsTimer) {
      clearInterval(this._physicsTimer);
      this._physicsTimer = null;
    }
    if (this._staticTimer) {
      clearInterval(this._staticTimer);
      this._staticTimer = null;
    }
    if (this._retryTimer) {
      clearInterval(this._retryTimer);
      this._retryTimer = null;
    }

    console.log(`[${this._opts.logPrefix} Buffered Reader] Stopped`);
  }

  /** Get latest buffers (for TripletAssembler to poll) */
  getLatestBuffers(): {
    physics: Buffer | null;
    graphics: Buffer | null;
    staticData: Buffer | null;
  } {
    if (this._graphics) this._graphicsBuffer = this._readMapped(this._graphics);
    return {
      physics: this._physicsBuffer,
      graphics: this._graphicsBuffer,
      staticData: this._staticBuffer,
    };
  }

  private _tryConnect(): void {
    if (!this._running || this._connected) return;

    try {
      // Load FFI if needed
      if (!this._kernel32) {
        const { dlopen, FFIType, ptr } = require("bun:ffi");
        this._kernel32 = dlopen("kernel32.dll", {
          OpenFileMappingW: {
            args: [FFIType.u32, FFIType.bool, FFIType.ptr],
            returns: FFIType.ptr,
          },
          MapViewOfFile: {
            args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.u32],
            returns: FFIType.ptr,
          },
          VirtualQuery: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.u64 },
          UnmapViewOfFile: { args: [FFIType.ptr], returns: FFIType.bool },
          CloseHandle: { args: [FFIType.ptr], returns: FFIType.bool },
          RtlCopyMemory: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.void },
        });
        this._ffiPtr = ptr;
      }

      // Open shared memory regions
      const physicsSize = this._opts.physicsSize;
      const graphicsSize = this._opts.graphicsSize;
      const staticSize = this._opts.staticSize;
      const FILE_MAP_READ = 0x0004;

      const physicsName = this._opts.physicsName;
      const graphicsName = this._opts.graphicsName;
      const staticName = this._opts.staticName;
      const physicsHandle = this._kernel32.symbols.OpenFileMappingW(
        FILE_MAP_READ,
        false,
        this._ffiPtr!(Buffer.from(`${physicsName}\0`, "utf16le"))
      );
      const graphicsHandle = this._kernel32.symbols.OpenFileMappingW(
        FILE_MAP_READ,
        false,
        this._ffiPtr!(Buffer.from(`${graphicsName}\0`, "utf16le"))
      );
      const staticHandle = this._kernel32.symbols.OpenFileMappingW(
        FILE_MAP_READ,
        false,
        this._ffiPtr!(Buffer.from(`${staticName}\0`, "utf16le"))
      );

      if (!physicsHandle || !graphicsHandle || !staticHandle) {
        return;
      }

      // Map views
      const physicsView = this._kernel32.symbols.MapViewOfFile(physicsHandle, FILE_MAP_READ, 0, 0, 0);
      const graphicsView = this._kernel32.symbols.MapViewOfFile(graphicsHandle, FILE_MAP_READ, 0, 0, 0);
      const staticView = this._kernel32.symbols.MapViewOfFile(staticHandle, FILE_MAP_READ, 0, 0, 0);

      if (!physicsView || !graphicsView || !staticView) {
        this._kernel32.symbols.CloseHandle(physicsHandle);
        this._kernel32.symbols.CloseHandle(graphicsHandle);
        this._kernel32.symbols.CloseHandle(staticHandle);
        return;
      }

      this._physics = { handle: Number(physicsHandle), view: Number(physicsView), size: physicsSize, readableBytes: this._queryRegionSize(physicsView, physicsSize) };
      this._graphics = {
        handle: Number(graphicsHandle),
        view: Number(graphicsView),
        size: graphicsSize,
        readableBytes: this._queryRegionSize(graphicsView, graphicsSize),
      };
      this._static = { handle: Number(staticHandle), view: Number(staticView), size: staticSize, readableBytes: this._queryRegionSize(staticView, staticSize) };

      this._connected = true;
      console.log(`[${this._opts.logPrefix} Buffered Reader] Connected to shared memory`);

      // Start polling at native rates
      this._startPolling();
    } catch (e) {
      console.error(`[${this._opts.logPrefix} Buffered Reader] Connection failed:`, e);
      this._disconnect();
    }
  }

  private _startPolling(): void {
    // Physics at 300Hz (every 3.33ms)
    this._physicsTimer = setInterval(() => {
      if (this._physics) {
        this._physicsBuffer = this._readMapped(this._physics);
      }
    }, 1000 / 300);

    // The graphics page is read at poll time: a separate graphics timer beating
    // against the assembler poll left it up to two game updates stale.
    if (this._graphics) this._graphicsBuffer = this._readMapped(this._graphics);
    this._staticTimer = setInterval(() => this._refreshStatic(), 1000 / 60);
  }

  private _refreshStatic(): void {
    if (!this._graphicsBuffer) return;
    const sessionIdOffset = this._opts.sessionIdOffset;
    if (sessionIdOffset !== null) this._refreshStaticBySessionId(this._graphicsBuffer, sessionIdOffset);
    else this._refreshStaticByPolling();
  }

  private _refreshStaticBySessionId(graphics: Buffer, sessionIdOffset: number): void {
    const refreshMs = this._opts.staticRefreshMs;
    const currentSessionId = graphics.readInt32LE(sessionIdOffset);
    if (this._static && (this._lastSessionId !== currentSessionId ||
        (refreshMs !== undefined && Date.now() - this._lastStaticReadAt >= refreshMs))) {
      this._staticBuffer = this._readMapped(this._static);
      this._lastSessionId = currentSessionId;
      this._lastStaticReadAt = Date.now();
    }
  }

  private _refreshStaticByPolling(): void {
    if (this._static) {
      // No stable session id available. The game may attach its shared
      // memory before populating the static page (e.g. we connect while
      // it is still in menus), so a single read can capture a zeroed
      // page. Re-read every poll until staticValid passes, then refresh
      // periodically to catch track/car changes mid-process.
      const now = Date.now();
      const refreshMs = this._opts.staticRefreshMs ?? 1000;
      if (!this._staticEverValid) {
        this._staticBuffer = this._readMapped(this._static);
        this._lastStaticReadAt = now;
        if (this._opts.staticValid?.(this._staticBuffer) ?? true) {
          this._staticEverValid = true;
          console.log(`[${this._opts.logPrefix} Buffered Reader] Static page populated`);
        }
      } else if (now - this._lastStaticReadAt >= refreshMs) {
        this._staticBuffer = this._readMapped(this._static);
        this._lastStaticReadAt = now;
      }
    }
  }

  /** Bytes actually mapped at `view`; older game builds expose a smaller section than the current layout. */
  private _queryRegionSize(view: unknown, expectedSize: number): number {
    const info = Buffer.alloc(MEMORY_BASIC_INFORMATION_SIZE);
    const written = Number(this._kernel32.symbols.VirtualQuery(view, this._ffiPtr!(info), BigInt(info.length)));
    if (written < MEMORY_BASIC_INFORMATION_SIZE) return 0;
    const regionSize = Number(info.readBigUInt64LE(MEMORY_BASIC_INFORMATION_REGION_SIZE_OFFSET));
    return Math.min(expectedSize, regionSize);
  }

  private _readMapped(mapped: MappedFile): Buffer {
    const start = Date.now();
    const dest = Buffer.alloc(mapped.size);
    const readable = mapped.readableBytes ?? mapped.size;
    if (readable > 0) this._kernel32.symbols.RtlCopyMemory(this._ffiPtr!(dest), mapped.view, readable);
    const duration = Date.now() - start;

    // Log if read takes >5ms (indicates real contention, normal reads are 1-2ms)
    if (duration > 5) {
      console.warn(`[${this._opts.logPrefix} Buffered Reader] Slow read: ${duration}ms for ${mapped.size} bytes`);
    }

    return dest;
  }

  private _disconnect(): void {
    const k32 = this._kernel32;
    if (k32) {
      if (this._physics) {
        k32.symbols.UnmapViewOfFile(this._physics.view);
        k32.symbols.CloseHandle(this._physics.handle);
        this._physics = null;
      }
      if (this._graphics) {
        k32.symbols.UnmapViewOfFile(this._graphics.view);
        k32.symbols.CloseHandle(this._graphics.handle);
        this._graphics = null;
      }
      if (this._static) {
        k32.symbols.UnmapViewOfFile(this._static.view);
        k32.symbols.CloseHandle(this._static.handle);
        this._static = null;
      }
    }
    this._connected = false;
  }
}
