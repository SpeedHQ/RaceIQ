import type * as BunFFI from "bun:ffi";
import {
  LMU_MAX_VEHICLES,
  LMU_MAPPING_NAME,
  LMU_SCORING_INFO,
  LMU_SCORING_INFO_OFFSET,
  LMU_SCORING_VEHICLE,
  LMU_SCORING_VEHICLE_SIZE,
  LMU_SCORING_VEHICLES_OFFSET,
  LMU_SESSION_EVENT_OFFSET,
  LMU_SHARED_MEMORY_SIZE,
  LMU_TELEMETRY,
  LMU_TELEMETRY_HEADER_OFFSET,
  LMU_TELEMETRY_INFO_OFFSET,
  LMU_TELEMETRY_INFO_SIZE,
} from "@raceiq/capture-formats/lmu/layout";

const TELEMETRY_HEADER_FIELD_BYTES = 3;
const SCORING_INFO_PEEK_BYTES = LMU_SCORING_INFO.inRealtime + 1;
const TELEMETRY_PEEK_BYTES = LMU_TELEMETRY.trackName + 64;
const SCORING_VEHICLE_PEEK_BYTES = LMU_SCORING_VEHICLE.inGarageStall + 1;

interface MappedHandles {
  dataHandle: number;
  dataView: number;
}

type NativePointer = number | bigint | null;

interface Kernel32Symbols {
  OpenFileMappingW(access: number, inherit: boolean, name: number): NativePointer;
  MapViewOfFile(
    handle: NativePointer,
    access: number,
    offsetHigh: number,
    offsetLow: number,
    size: number,
  ): NativePointer;
  UnmapViewOfFile(view: NativePointer): boolean;
  CloseHandle(handle: NativePointer): boolean;
  RtlCopyMemory(destination: number, source: NativePointer, size: number): void;
}

interface Kernel32Library {
  symbols: Kernel32Symbols;
}

export function lmuSnapshotsCoherent(first: Buffer, second: Buffer): boolean {
  if (first.length < LMU_SHARED_MEMORY_SIZE || second.length < LMU_SHARED_MEMORY_SIZE) return false;
  if (!first.subarray(0, 72).equals(second.subarray(0, 72))) return false;
  const vehicleCount = first.readInt32LE(LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.numberOfVehicles);
  if (vehicleCount < 0 || vehicleCount > LMU_MAX_VEHICLES) return false;
  const scoringEnd = LMU_SCORING_VEHICLES_OFFSET + vehicleCount * LMU_SCORING_VEHICLE_SIZE;
  if (!first.subarray(LMU_SCORING_INFO_OFFSET, scoringEnd).equals(second.subarray(LMU_SCORING_INFO_OFFSET, scoringEnd))) return false;
  if (!first.subarray(LMU_TELEMETRY_HEADER_OFFSET, LMU_TELEMETRY_INFO_OFFSET).equals(second.subarray(LMU_TELEMETRY_HEADER_OFFSET, LMU_TELEMETRY_INFO_OFFSET))) return false;
  const activeVehicles = first.readUInt8(LMU_TELEMETRY_HEADER_OFFSET);
  const playerIndex = first.readUInt8(LMU_TELEMETRY_HEADER_OFFSET + 1);
  const playerHasVehicle = first.readUInt8(LMU_TELEMETRY_HEADER_OFFSET + 2) !== 0;
  if (activeVehicles > LMU_MAX_VEHICLES || (playerHasVehicle && (activeVehicles === 0 || playerIndex >= activeVehicles))) return false;
  if (!playerHasVehicle) return true;
  for (let index = 0; index < activeVehicles; index++) {
    const telemetryStart = LMU_TELEMETRY_INFO_OFFSET + index * LMU_TELEMETRY_INFO_SIZE;
    const end = index === playerIndex ? telemetryStart + LMU_TELEMETRY_INFO_SIZE : telemetryStart + 4;
    if (!first.subarray(telemetryStart, end).equals(second.subarray(telemetryStart, end))) return false;
  }
  return true;
}
/** Bun FFI reader for Studio 397's built-in LMU_Data mapping. */
export class LMUSharedMemoryReader {
  private kernel32: Kernel32Library | null = null;
  private ffiPointer: typeof BunFFI.ptr | null = null;
  private mapped: MappedHandles | null = null;
  private readonly snapshot = Buffer.allocUnsafe(LMU_SHARED_MEMORY_SIZE);
  private readonly verificationSnapshot = Buffer.allocUnsafe(
    LMU_SHARED_MEMORY_SIZE,
  );
  private snapshotCoherent = false;
  private playerScoringOffset: number | null = null;
  private retryTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  // fallow-ignore-next-line unused-class-member -- required by the LMUFrameReader interface
  start(): void {
    if (this.running) return;
    this.running = true;
    this.tryConnect();
    this.retryTimer = setInterval(() => this.tryConnect(), 2_000);
    this.retryTimer.unref?.();
  }

  // fallow-ignore-next-line unused-class-member -- required by the LMUFrameReader interface
  async stop(): Promise<void> {
    this.running = false;
    if (this.retryTimer) {
      clearInterval(this.retryTimer);
      this.retryTimer = null;
    }
    this.disconnect();
  }

  // fallow-ignore-next-line unused-class-member -- required by the LMUFrameReader interface
  readLatest(): Buffer | null {
    const mapped = this.mapped;
    if (!mapped || !this.kernel32 || !this.ffiPointer) return null;

    // Bun FFI cannot call Windows Interlocked* intrinsics used by Studio 397's
    // C++ sample lock. Two back-to-back copies plus equality checks over every
    // consumed region reject snapshots modified during capture without blocking
    // Bun's main thread on LMU's event or lock.
    this.copyMappedMemory(this.snapshot, mapped.dataView, 0, LMU_SHARED_MEMORY_SIZE);
    this.copyMappedMemory(this.verificationSnapshot, mapped.dataView, 0, LMU_SHARED_MEMORY_SIZE);
    this.snapshotCoherent = lmuSnapshotsCoherent(this.snapshot, this.verificationSnapshot);
    if (!this.snapshotCoherent) return null;
    this.playerScoringOffset = this.findPlayerScoringOffset();
    return this.snapshot;
  }

  /**
   * Compares the clock, session, event and player-state fields with the last coherent snapshot. The copy is
   * unverified, so it only decides whether readLatest() is worth calling, never what a frame contains.
   */
  // fallow-ignore-next-line unused-class-member -- optional LMUFrameReader method called by source.ts
  unchangedSinceRead(): boolean {
    if (!this.mapped || !this.snapshotCoherent) return false;
    if (!this.regionUnchanged(LMU_TELEMETRY_HEADER_OFFSET, TELEMETRY_HEADER_FIELD_BYTES) ||
        !this.regionUnchanged(LMU_SCORING_INFO_OFFSET, SCORING_INFO_PEEK_BYTES) ||
        !this.regionUnchanged(LMU_SESSION_EVENT_OFFSET, 4)) return false;
    if (this.playerScoringOffset !== null && !this.regionUnchanged(this.playerScoringOffset, SCORING_VEHICLE_PEEK_BYTES)) return false;
    if (this.snapshot.readUInt8(LMU_TELEMETRY_HEADER_OFFSET + 2) === 0) return true;
    const slot = this.snapshot.readUInt8(LMU_TELEMETRY_HEADER_OFFSET + 1);
    return this.regionUnchanged(LMU_TELEMETRY_INFO_OFFSET + slot * LMU_TELEMETRY_INFO_SIZE, TELEMETRY_PEEK_BYTES);
  }

  private regionUnchanged(offset: number, length: number): boolean {
    this.copyMappedMemory(this.verificationSnapshot, this.mapped!.dataView, offset, length);
    return this.verificationSnapshot.compare(this.snapshot, offset, offset + length, offset, offset + length) === 0;
  }

  private findPlayerScoringOffset(): number | null {
    const count = this.snapshot.readInt32LE(LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.numberOfVehicles);
    for (let index = 0; index < count; index++) {
      const offset = LMU_SCORING_VEHICLES_OFFSET + index * LMU_SCORING_VEHICLE_SIZE;
      if (this.snapshot.readUInt8(offset + LMU_SCORING_VEHICLE.isPlayer) !== 0) return offset;
    }
    return null;
  }

  private copyMappedMemory(destination: Buffer, view: number, offset: number, length: number): void {
    this.kernel32!.symbols.RtlCopyMemory(
      this.ffiPointer!(destination, offset),
      view + offset,
      length,
    );
  }

  private loadKernel32(): void {
    if (this.kernel32) return;
    const { dlopen, FFIType, ptr } =
      require("bun:ffi") as typeof BunFFI;
    const library = dlopen("kernel32.dll", {
      OpenFileMappingW: {
        args: [FFIType.u32, FFIType.bool, FFIType.ptr],
        returns: FFIType.ptr,
      },
      MapViewOfFile: {
        args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.u32],
        returns: FFIType.ptr,
      },
      UnmapViewOfFile: {
        args: [FFIType.ptr],
        returns: FFIType.bool,
      },
      CloseHandle: {
        args: [FFIType.ptr],
        returns: FFIType.bool,
      },
      RtlCopyMemory: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.u64],
        returns: FFIType.void,
      },
    });
    // bun:ffi builds symbol methods from declarations above; this named cast
    // keeps unsafe native boundary isolated from reader state.
    this.kernel32 = library as unknown as Kernel32Library;
    this.ffiPointer = ptr;
  }

  private tryConnect(): void {
    if (!this.running || this.mapped) return;
    try {
      this.loadKernel32();
      const kernel32 = this.kernel32;
      const pointer = this.ffiPointer;
      if (!kernel32 || !pointer) return;

      const FILE_MAP_READ = 0x0004;
      const dataHandle = kernel32.symbols.OpenFileMappingW(
        FILE_MAP_READ,
        false,
        pointer(Buffer.from(`${LMU_MAPPING_NAME}\0`, "utf16le")),
      );
      if (!dataHandle) return;

      const dataView = kernel32.symbols.MapViewOfFile(
        dataHandle,
        FILE_MAP_READ,
        0,
        0,
        LMU_SHARED_MEMORY_SIZE,
      );
      if (!dataView) {
        kernel32.symbols.CloseHandle(dataHandle);
        return;
      }

      this.mapped = {
        dataHandle: Number(dataHandle),
        dataView: Number(dataView),
      };
      console.log("[LMU] Connected to LMU_Data shared memory");
    } catch (error) {
      console.error(
        "[LMU] Shared memory connection failed:",
        error instanceof Error ? error.message : error,
      );
      this.disconnect();
    }
  }

  private disconnect(): void {
    this.snapshotCoherent = false;
    const mapped = this.mapped;
    if (!mapped || !this.kernel32) return;
    this.kernel32.symbols.UnmapViewOfFile(mapped.dataView);
    this.kernel32.symbols.CloseHandle(mapped.dataHandle);
    this.mapped = null;
  }
}
