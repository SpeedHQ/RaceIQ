import { open, type FileHandle } from "node:fs/promises";
import { promisify } from "node:util";
import { inflate, zstdDecompress } from "node:zlib";

// ERP v3 layout and codec IDs: Ego Engine Modding, src/EgoEngineLibrary/Archive/Erp.
const HEADER_SIZE = 48;
const INDEX_HEADER_SIZE = 8;
const RESOURCE_FIXED_SIZE = 43; // Includes the entry length and trailing 16-byte hash.
const FRAGMENT_ENTRY_SIZE = 33;
const MAX_INDEX_BYTES = 16 * 1024 * 1024;
const MAX_FRAGMENT_BYTES = 128 * 1024 * 1024;
const decodeZlib = promisify(inflate);
const decodeZstd = promisify(zstdDecompress);

export interface F1ErpFragment {
  readonly name: string;
  readonly flags: number;
  readonly storedSize: number;
  readonly decodedSize: number;
  readonly compression: number;
}

export interface F1ErpResource {
  readonly name: string;
  readonly type: string;
  readonly fragments: readonly F1ErpFragment[];
}

export interface F1ErpArchive {
  readonly resources: readonly F1ErpResource[];
  getResource(name: string): F1ErpResource | undefined;
  readFragment(resource: F1ErpResource, index: number): Promise<Buffer>;
  close(): Promise<void>;
}

async function readExactly(file: FileHandle, offset: number, size: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(size);
  let read = 0;
  while (read < size) {
    const { bytesRead } = await file.read(buffer, read, size - read, offset + read);
    if (!bytesRead) throw new Error("Unexpected end of F1 ERP file");
    read += bytesRead;
  }
  return buffer;
}

function readString(buffer: Buffer, offset: number, length: number): string {
  const end = offset + length;
  let stop = offset;
  while (stop < end && buffer[stop] !== 0) stop++;
  return buffer.toString("utf8", offset, stop);
}

async function readPayload(file: FileHandle, offset: number, fragment: F1ErpFragment): Promise<Buffer> {
  const { compression, storedSize, decodedSize } = fragment;
  if (storedSize > MAX_FRAGMENT_BYTES || decodedSize > MAX_FRAGMENT_BYTES) {
    throw new Error("F1 ERP fragment exceeds the read limit");
  }

  let decoder: typeof decodeZlib | typeof decodeZstd | undefined;
  switch (compression) {
    case 0x00:
    case 0x81:
    case 0x90:
    case 0x91:
      if (storedSize !== decodedSize) throw new Error("Invalid F1 ERP raw fragment size");
      break;
    case 0x01:
      decoder = decodeZlib;
      break;
    case 0x03:
    case 0x10:
    case 0x11:
      decoder = decodeZstd;
      break;
    default:
      throw new Error(`Unsupported F1 ERP fragment compression: 0x${compression.toString(16)}`);
  }

  const stored = await readExactly(file, offset, storedSize);
  if (!decoder) return stored;
  const decoded = await decoder(stored, { maxOutputLength: Math.max(1, decodedSize) });
  if (decoded.length !== decodedSize) throw new Error("Invalid F1 ERP decoded fragment size");
  return decoded;
}

export async function openF1Erp(path: string): Promise<F1ErpArchive> {
  const file = await open(path, "r");
  try {
    const { size: fileSize } = await file.stat();
    const header = await readExactly(file, 0, HEADER_SIZE);
    if (header.toString("ascii", 0, 4) !== "ERPK" || header.readUInt32LE(4) !== 3) {
      throw new Error("Expected an F1 ERP v3 archive");
    }
    const indexOffset = Number(header.readBigUInt64LE(16));
    const indexSize = Number(header.readBigUInt64LE(24));
    const dataOffset = Number(header.readBigUInt64LE(32));
    if (!Number.isSafeInteger(fileSize) || indexOffset < HEADER_SIZE || dataOffset > fileSize ||
      indexSize < INDEX_HEADER_SIZE || indexSize > MAX_INDEX_BYTES || indexSize > dataOffset - indexOffset) {
      throw new Error("Invalid F1 ERP index bounds");
    }

    const table = await readExactly(file, indexOffset, indexSize);
    const resourceCount = table.readUInt32LE(0);
    const fragmentCount = table.readUInt32LE(4);
    if (resourceCount > (indexSize - INDEX_HEADER_SIZE) / RESOURCE_FIXED_SIZE) {
      throw new Error("Invalid F1 ERP resource count");
    }

    const resources: F1ErpResource[] = [];
    const byName = new Map<string, F1ErpResource>();
    const filePosition = Symbol("F1 ERP fragment position");
    type IndexedFragment = F1ErpFragment & { readonly [filePosition]: number };
    const dataSize = fileSize - dataOffset;
    let position = INDEX_HEADER_SIZE;
    let fragmentsSeen = 0;
    for (let entry = 0; entry < resourceCount; entry++) {
      if (indexSize - position < RESOURCE_FIXED_SIZE) throw new Error("Truncated F1 ERP resource entry");
      const end = position + 4 + table.readUInt32LE(position);
      const nameLength = table.readInt16LE(position + 4);
      const nameOffset = position + 6;
      const typeOffset = nameOffset + nameLength;
      if (nameLength < 0 || end > indexSize || end - position < RESOURCE_FIXED_SIZE + nameLength) {
        throw new Error("Invalid F1 ERP resource bounds");
      }
      const name = readString(table, nameOffset, nameLength);
      const type = readString(table, typeOffset, 16);
      const count = table[typeOffset + 20];
      if (end - position !== RESOURCE_FIXED_SIZE + nameLength + count * FRAGMENT_ENTRY_SIZE) {
        throw new Error(`Invalid F1 ERP entry size for ${name}`);
      }
      position = typeOffset + 21;
      const fragments: IndexedFragment[] = [];
      for (let index = 0; index < count; index++, position += FRAGMENT_ENTRY_SIZE) {
        const offset = Number(table.readBigUInt64LE(position + 4));
        const decodedSize = Number(table.readBigUInt64LE(position + 12));
        const storedSize = Number(table.readBigUInt64LE(position + 25));
        if (offset > dataSize || storedSize > dataSize - offset || !Number.isSafeInteger(decodedSize)) {
          throw new Error(`Invalid F1 ERP fragment bounds for ${name}`);
        }
        fragments.push({
          name: readString(table, position, 4),
          flags: table.readInt32LE(position + 20),
          compression: table[position + 24],
          storedSize,
          decodedSize,
          [filePosition]: dataOffset + offset,
        });
      }
      const resource = { name, type, fragments };
      resources.push(resource);
      if (!byName.has(name)) byName.set(name, resource);
      fragmentsSeen += count;
      position = end;
    }
    if (position !== indexSize || fragmentsSeen !== fragmentCount) throw new Error("Invalid F1 ERP index size");

    return {
      resources,
      getResource: name => byName.get(name),
      async readFragment(resource, index) {
        const fragment = resource.fragments[index] as IndexedFragment | undefined;
        if (fragment?.[filePosition] === undefined) throw new Error("Fragment is not in this F1 ERP archive");
        return readPayload(file, fragment[filePosition], fragment);
      },
      close: () => file.close(),
    };
  } catch (error) {
    await file.close();
    throw error;
  }
}
