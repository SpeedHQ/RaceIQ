import type * as BunFFI from "bun:ffi";

export function openFileMappingKernel32() {
  // Platform-specific exception to the static-import rule: bun:ffi and
  // kernel32 only exist for the Windows-native readers.
  const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof BunFFI;
  const library = dlopen("kernel32.dll", {
    OpenFileMappingW: { args: [FFIType.u32, FFIType.bool, FFIType.ptr], returns: FFIType.ptr },
    MapViewOfFile: { args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.u64], returns: FFIType.ptr },
    UnmapViewOfFile: { args: [FFIType.ptr], returns: FFIType.bool },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.bool },
    VirtualQuery: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.u64 },
    RtlCopyMemory: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.void },
  });
  return { library, ptr };
}
