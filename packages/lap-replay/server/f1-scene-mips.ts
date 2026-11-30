import { open, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

const mipRecordBytes = 26;
const maxSidecarBytes = 256 * 1024 * 1024;
const maxMipBytes = 32 * 1024 * 1024;

export type F1MipReader = (
  name: string, descriptor: Buffer, width: number, height: number, blockBytes: number, maxDimension: number,
) => Promise<{ width: number; height: number; data: Buffer } | undefined>;

// Sidecar codec 3 is a raw LZ4 block, unlike fragment codec 3 in the ERP container.
function decodeMipBlock(input: Buffer, size: number): Buffer | undefined {
  const output = Buffer.allocUnsafe(size);
  let read = 0, written = 0;
  function length(value: number) {
    if (value === 15) {
      let extra: number | undefined;
      do {
        extra = input[read++];
        if (extra === undefined) return Infinity;
        value += extra;
      } while (extra === 255);
    }
    return value;
  }
  while (read < input.length) {
    const token = input[read++]!;
    const literal = length(token >>> 4);
    if (literal > size - written || literal > input.length - read) return undefined;
    input.copy(output, written, read, read + literal);
    read += literal;
    written += literal;
    if (read === input.length) return written === size ? output : undefined;
    if (input.length - read < 2) return undefined;
    const distance = input.readUInt16LE(read);
    read += 2;
    const match = length(token & 15) + 4;
    if (!distance || distance > written || match > size - written) return undefined;
    // LZ4 backreferences may overlap their destination and generate new source bytes.
    const start = written - distance;
    const end = written + match;
    if (match <= distance) {
      output.copy(output, written, start, start + match);
      written = end;
    } else {
      for (let source = start; written < end;) output[written++] = output[source++]!;
    }
  }
}

export function f1MipReader(commonErpPath: string): F1MipReader | undefined {
  if (!isAbsolute(commonErpPath)) return undefined;
  const wep = dirname(commonErpPath);
  const track = basename(dirname(wep));
  const root = resolve(wep, "../../../../..");
  if (!/^[a-z0-9_]+$/.test(track) || resolve(commonErpPath) !== resolve(root,
    "2025_asset_groups", "environment_package", "tracks", track, "wep", `${track}_common.erp`)) return undefined;

  const allowedFolders = [
    "environment_package/core_assets/shared_textures/terrain/textures/track/",
    `environment_package/tracks/${track}/terrain/textures/`,
  ];
  let canonicalRoot: Promise<string> | undefined;
  return async (name, descriptor, width, height, blockBytes, maxDimension) => {
    const pathBytes = descriptor[0];
    if (!pathBytes || descriptor.length < pathBytes + 6 || descriptor[pathBytes + 1] !== 0) return undefined;
    const path = descriptor.toString("utf8", 1, pathBytes + 1);
    const match = /^(.*)\.20\d{2}\.mipmaps$/.exec(path);
    if (!match || name !== `eaid://${match[1]}.image` || !allowedFolders.some(folder => path.startsWith(folder)
      && /^[a-z0-9_]+\.(?:tif|dds)\.20\d{2}\.mipmaps$/.test(path.slice(folder.length)))) return undefined;

    const table = pathBytes + 2;
    const count = descriptor.readUInt32LE(table);
    if (!count || count > 14 || table + 4 + mipRecordBytes * count + 8 !== descriptor.length) return undefined;
    // Streamed records store the mips immediately above the resident dimensions, largest first.
    let w = width * 2 ** count, h = height * 2 ** count;
    if (Math.max(w, h) > 16_384) return undefined;
    let mip: { width: number; height: number; offset: number; stored: number; size: number; codec: number } | undefined;
    let total = 0;
    for (let i = 0; i < count; i++, w /= 2, h /= 2) {
      const at = table + 4 + i * mipRecordBytes;
      const codec = descriptor[at + 1];
      if (descriptor[at] !== 0 || (codec !== 0 && codec !== 3)) return undefined;
      const offset = Number(descriptor.readBigUInt64LE(at + 2));
      const stored = Number(descriptor.readBigUInt64LE(at + 10));
      const size = Math.ceil(w / 4) * Math.ceil(h / 4) * blockBytes;
      if (offset !== total || !stored || stored > maxSidecarBytes - total || (codec === 0 && stored !== size)
        || descriptor.readBigUInt64LE(at + 18) !== BigInt(size)) return undefined;
      if (!mip && Math.max(w, h) <= maxDimension && stored <= maxMipBytes && size <= maxMipBytes) {
        mip = { width: w, height: h, offset, stored, size, codec };
      }
      total += stored;
    }
    if (!mip) return undefined;

    try {
      const install = await (canonicalRoot ??= realpath(root));
      const expected = resolve(install, path);
      const candidate = await realpath(expected);
      // Only read the exact allowlisted texture path; reject redirected files or directories.
      if (relative(expected, candidate)) return undefined;
      const file = await open(candidate, "r");
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size !== total) return undefined;
        const stored = Buffer.allocUnsafe(mip.stored);
        for (let done = 0; done < stored.length;) {
          const { bytesRead } = await file.read(stored, done, stored.length - done, mip.offset + done);
          if (!bytesRead) return undefined;
          done += bytesRead;
        }
        const data = mip.codec === 0 ? stored : decodeMipBlock(stored, mip.size);
        if (data) return { width: mip.width, height: mip.height, data };
      } finally {
        await file.close();
      }
    } catch {
      // A missing, corrupt or replaced sidecar leaves the validated resident chain usable.
    }
  };
}
