/**
 * Dump-mode only: an independent read-only view of a named Windows file
 * mapping, used to copy raw game memory 1:1 into `.riqdump` files. It opens its
 * own mapping so the production readers stay untouched.
 */
import type * as BunFFI from "bun:ffi";

const FILE_MAP_READ = 0x0004;
const MEMORY_BASIC_INFORMATION_SIZE = 48;
const REGION_SIZE_OFFSET = 24;

interface Kernel32 {
  symbols: {
    OpenFileMappingW(access: number, inherit: boolean, name: unknown): unknown;
    MapViewOfFile(handle: unknown, access: number, high: number, low: number, size: number): unknown;
    UnmapViewOfFile(view: unknown): boolean;
    CloseHandle(handle: unknown): boolean;
    VirtualQuery(address: unknown, info: unknown, size: bigint): bigint;
    RtlCopyMemory(destination: unknown, source: unknown, size: bigint): void;
  };
}

export class RawSectionTap {
  private kernel32: Kernel32 | null = null;
  private ptr: ((buffer: Buffer) => unknown) | null = null;
  private handle: unknown = null;
  private view: unknown = null;
  private viewAddress = 0;
  private _size = 0;

  private readonly mappingName: string;

  constructor(mappingName: string) {
    this.mappingName = mappingName;
  }

  /** Mapped region size in bytes; 0 while not connected. */
  // fallow-ignore-next-line unused-class-member -- required by the IRacingRawMemoryTap interface
  get size(): number {
    return this._size;
  }

  /** Maps the whole section if the game has created it. Returns whether the tap is connected. */
  connect(): boolean {
    if (this.view) return true;
    if (process.platform !== "win32") return false;
    if (!this.kernel32) {
      // Platform-specific exception to the static-import rule: bun:ffi and
      // kernel32 only exist for the Windows-native dump capture.
      const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof BunFFI;
      this.kernel32 = dlopen("kernel32.dll", {
        OpenFileMappingW: { args: [FFIType.u32, FFIType.bool, FFIType.ptr], returns: FFIType.ptr },
        MapViewOfFile: { args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.u64], returns: FFIType.ptr },
        UnmapViewOfFile: { args: [FFIType.ptr], returns: FFIType.bool },
        CloseHandle: { args: [FFIType.ptr], returns: FFIType.bool },
        VirtualQuery: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.u64 },
        RtlCopyMemory: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.void },
      }) as unknown as Kernel32;
      this.ptr = ptr;
    }
    const k = this.kernel32.symbols;
    const handle = k.OpenFileMappingW(FILE_MAP_READ, false, this.ptr!(Buffer.from(`${this.mappingName}\0`, "utf16le")));
    if (!handle) return false;
    const view = k.MapViewOfFile(handle, FILE_MAP_READ, 0, 0, 0);
    if (!view) {
      k.CloseHandle(handle);
      return false;
    }
    const info = Buffer.alloc(MEMORY_BASIC_INFORMATION_SIZE);
    if (!k.VirtualQuery(view, this.ptr!(info), BigInt(info.length))) {
      k.UnmapViewOfFile(view);
      k.CloseHandle(handle);
      return false;
    }
    this.handle = handle;
    this.view = view;
    this.viewAddress = Number(view);
    this._size = Number(info.readBigUInt64LE(REGION_SIZE_OFFSET));
    return true;
  }

  /** Copies `length` bytes at `offset` (default: the whole region). Null while not connected or out of range. */
  copy(offset = 0, length = this._size - offset): Buffer | null {
    if (!this.view || offset < 0 || length < 0 || offset + length > this._size) return null;
    const out = Buffer.allocUnsafe(length);
    this.kernel32!.symbols.RtlCopyMemory(this.ptr!(out), this.viewAddress + offset, BigInt(length));
    return out;
  }

  close(): void {
    if (!this.kernel32 || !this.view) return;
    this.kernel32.symbols.UnmapViewOfFile(this.view);
    this.kernel32.symbols.CloseHandle(this.handle);
    this.view = null;
    this.handle = null;
    this.viewAddress = 0;
    this._size = 0;
  }
}
