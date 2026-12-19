import type * as BunFFI from "bun:ffi";
import { hasSupportedRaceRoomLayout, RACEROOM_MAPPING, RACEROOM_MEMORY_SIZE } from "./layout";

const FILE_MAP_READ = 4;
const RECONNECT_INTERVAL_MS = 1000;

function loadMappingApi() {
  const { dlopen, FFIType: t, ptr } = require("bun:ffi") as typeof BunFFI;
  const library = dlopen("kernel32.dll", {
    OpenFileMappingW: { args: [t.u32, t.bool, t.ptr], returns: t.ptr },
    MapViewOfFile: { args: [t.ptr, t.u32, t.u32, t.u32, t.u64], returns: t.ptr },
    UnmapViewOfFile: { args: [t.ptr], returns: t.bool },
    CloseHandle: { args: [t.ptr], returns: t.bool },
    RtlCopyMemory: { args: [t.ptr, t.ptr, t.u64], returns: t.void },
  });
  return { library, ptr };
}

export class RaceRoomSharedMemoryReader {
  private api: ReturnType<typeof loadMappingApi> | null = null;
  private view: ReturnType<ReturnType<typeof loadMappingApi>["library"]["symbols"]["MapViewOfFile"]> = null;
  private nextConnectAt = 0;
  private readonly first = Buffer.alloc(RACEROOM_MEMORY_SIZE);
  private readonly second = Buffer.alloc(RACEROOM_MEMORY_SIZE);

  private readonly mappingName: string;

  constructor(mappingName = RACEROOM_MAPPING) {
    this.mappingName = mappingName;
  }

  readLatest(): Buffer | null {
    if (process.platform !== "win32") return null;
    if (!this.view && Date.now() >= this.nextConnectAt) this.connect();
    if (!this.view || !this.api) return null;

    const { library: { symbols }, ptr } = this.api;
    symbols.RtlCopyMemory(ptr(this.first), this.view, this.first.length);
    symbols.RtlCopyMemory(ptr(this.second), this.view, this.second.length);
    if (!this.first.equals(this.second)) return null;
    if (!hasSupportedRaceRoomLayout(this.first)) {
      this.disconnect();
      return null;
    }
    return Buffer.from(this.first);
  }

  disconnect(): void {
    if (this.view) this.api?.library.symbols.UnmapViewOfFile(this.view);
    this.view = null;
  }

  stop(): void {
    this.disconnect();
    this.api?.library.close();
    this.api = null;
    this.nextConnectAt = 0;
  }

  private connect(): void {
    this.nextConnectAt = Date.now() + RECONNECT_INTERVAL_MS;
    const { library: { symbols }, ptr } = this.api ??= loadMappingApi();
    const name = Buffer.from(this.mappingName + "\0", "utf16le");
    const handle = symbols.OpenFileMappingW(FILE_MAP_READ, false, ptr(name));
    if (!handle) return;
    try {
      this.view = symbols.MapViewOfFile(handle, FILE_MAP_READ, 0, 0, RACEROOM_MEMORY_SIZE);
    } finally {
      symbols.CloseHandle(handle);
    }
  }
}
