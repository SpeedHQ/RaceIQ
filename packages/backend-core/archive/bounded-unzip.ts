type ZipEntries = Record<string, Uint8Array>;

const MIB = 1024 * 1024;

const MAX_ARCHIVE_UPLOAD_BYTES = 512 * MIB;

export interface ZipExtractionLimits {
  maxArchiveBytes: number;
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  strictEntryNames?: boolean;
}

export const MOTEC_ZIP_LIMITS: ZipExtractionLimits = {
  maxArchiveBytes: MAX_ARCHIVE_UPLOAD_BYTES,
  maxEntries: 32,
  maxEntryBytes: 512 * MIB,
  maxTotalBytes: 768 * MIB,
};

export const LAPS_ZIP_LIMITS: ZipExtractionLimits = {
  maxArchiveBytes: MAX_ARCHIVE_UPLOAD_BYTES,
  maxEntries: 256,
  maxEntryBytes: 512 * MIB,
  maxTotalBytes: 1024 * MIB,
};

export function assertArchiveUploadSize(byteLength: number): void {
  if (!Number.isSafeInteger(byteLength) || byteLength < 0) {
    throw new Error("Archive size is invalid");
  }
  if (byteLength > MAX_ARCHIVE_UPLOAD_BYTES) {
    throw new Error("Archive exceeds the 512 MiB upload limit");
  }
}

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_DIRECTORY_FILE_HEADER = 0x02014b50;
const END_RECORD_BYTES = 22;
const CENTRAL_FILE_HEADER_BYTES = 46;
const MAX_ZIP_COMMENT_BYTES = 0xffff;
const ZIP64_U16_SENTINEL = 0xffff;
const ZIP64_U32_SENTINEL = 0xffffffff;
const zipNameDecoder = new TextDecoder();

function findEndRecord(view: DataView): number {
  const firstPossibleEnd = Math.max(
    0,
    view.byteLength - END_RECORD_BYTES - MAX_ZIP_COMMENT_BYTES,
  );
  for (
    let offset = view.byteLength - END_RECORD_BYTES;
    offset >= firstPossibleEnd;
    offset--
  ) {
    if (view.getUint32(offset, true) !== END_OF_CENTRAL_DIRECTORY) continue;
    const commentLength = view.getUint16(offset + 20, true);
    if (offset + END_RECORD_BYTES + commentLength === view.byteLength) return offset;
  }
  throw new Error("ZIP archive is missing its central directory");
}

function readCentralDirectory(view: DataView, endOffset: number, maxEntries: number): { entryCount: number; start: number; end: number } {
  const diskNumber = view.getUint16(endOffset + 4, true);
  const centralDirectoryDisk = view.getUint16(endOffset + 6, true);
  const entriesOnDisk = view.getUint16(endOffset + 8, true);
  const entryCount = view.getUint16(endOffset + 10, true);
  const centralDirectoryBytes = view.getUint32(endOffset + 12, true);
  const centralDirectoryOffset = view.getUint32(endOffset + 16, true);
  if (diskNumber !== 0 || centralDirectoryDisk !== 0 || entriesOnDisk !== entryCount) {
    throw new Error("Multi-disk ZIP archives are not supported");
  }
  if (
    entryCount === ZIP64_U16_SENTINEL ||
    centralDirectoryBytes === ZIP64_U32_SENTINEL ||
    centralDirectoryOffset === ZIP64_U32_SENTINEL
  ) {
    throw new Error("ZIP64 archives are not supported");
  }
  if (entryCount > maxEntries) {
    throw new Error(`ZIP archive exceeds the ${maxEntries}-entry limit`);
  }

  const centralDirectoryEnd =
    centralDirectoryOffset + centralDirectoryBytes;
  if (
    centralDirectoryEnd > endOffset ||
    !Number.isSafeInteger(centralDirectoryEnd)
  ) {
    throw new Error("ZIP central directory is invalid");
  }
  return { entryCount, start: centralDirectoryOffset, end: centralDirectoryEnd };
}

interface ZipEntryHeader {
  flags: number;
  compression: number;
  originalSize: number;
  nameLength: number;
  nextCursor: number;
}

function readEntryHeader(view: DataView, cursor: number, centralDirectoryEnd: number): ZipEntryHeader {
  if (
    cursor + CENTRAL_FILE_HEADER_BYTES > centralDirectoryEnd ||
    view.getUint32(cursor, true) !== CENTRAL_DIRECTORY_FILE_HEADER
  ) {
    throw new Error("ZIP central directory is invalid");
  }

  const flags = view.getUint16(cursor + 8, true);
  const compression = view.getUint16(cursor + 10, true);
  const compressedSize = view.getUint32(cursor + 20, true);
  const originalSize = view.getUint32(cursor + 24, true);
  const nameLength = view.getUint16(cursor + 28, true);
  const extraLength = view.getUint16(cursor + 30, true);
  const commentLength = view.getUint16(cursor + 32, true);
  const startingDisk = view.getUint16(cursor + 34, true);
  const nextCursor =
    cursor +
    CENTRAL_FILE_HEADER_BYTES +
    nameLength +
    extraLength +
    commentLength;
  if (nextCursor > centralDirectoryEnd || startingDisk !== 0) {
    throw new Error("ZIP central directory is invalid");
  }
  if (
    compressedSize === ZIP64_U32_SENTINEL ||
    originalSize === ZIP64_U32_SENTINEL
  ) {
    throw new Error("ZIP64 archives are not supported");
  }
  return { flags, compression, originalSize, nameLength, nextCursor };
}

function admitStrictEntryName(name: string, seenNames: Set<string>): void {
  if (!name || !/^[\x20-\x7e]+$/.test(name) || name.startsWith("/") || name.includes("\\") || name.split("/").some((part) => part === "." || part === ".." || part === "")) {
    throw new Error("ZIP entry path is unsafe");
  }
  if (seenNames.has(name)) throw new Error(`ZIP entry "${name}" is duplicated`);
  seenNames.add(name);
}

function assertEntryReadable(decodedName: string, { flags, compression, originalSize }: ZipEntryHeader, maxEntryBytes: number): void {
  const name = decodedName.replace(/[^\x20-\x7e]/g, "?").slice(0, 128);
  if ((flags & 1) !== 0) {
    throw new Error(`ZIP entry "${name}" is encrypted`);
  }
  if (compression !== 0 && compression !== 8) {
    throw new Error(`ZIP entry "${name}" uses unsupported compression`);
  }
  if (originalSize > maxEntryBytes) {
    throw new Error(`ZIP entry "${name}" exceeds the uncompressed size limit`);
  }
}

export function preflightZip(bytes: Uint8Array, limits: ZipExtractionLimits): void {
  if (bytes.byteLength > limits.maxArchiveBytes) {
    throw new Error("ZIP archive exceeds the compressed size limit");
  }
  if (bytes.byteLength < END_RECORD_BYTES) {
    throw new Error("ZIP archive is missing its central directory");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const directory = readCentralDirectory(view, findEndRecord(view), limits.maxEntries);

  let cursor = directory.start;
  let totalBytes = 0;
  const entryNames = new Set<string>();
  for (let index = 0; index < directory.entryCount; index++) {
    const header = readEntryHeader(view, cursor, directory.end);
    const nameBytes = bytes.subarray(
      cursor + CENTRAL_FILE_HEADER_BYTES,
      cursor + CENTRAL_FILE_HEADER_BYTES + header.nameLength,
    );
    const decodedName = zipNameDecoder.decode(nameBytes);
    if (limits.strictEntryNames) admitStrictEntryName(decodedName, entryNames);
    assertEntryReadable(decodedName, header, limits.maxEntryBytes);
    totalBytes += header.originalSize;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > limits.maxTotalBytes) {
      throw new Error("ZIP archive exceeds the total uncompressed size limit");
    }
    cursor = header.nextCursor;
  }
  if (cursor !== directory.end) {
    throw new Error("ZIP central directory is invalid");
  }
}

export async function createZip(entries: Record<string, Uint8Array | string>): Promise<Uint8Array<ArrayBuffer>> {
  return new Bun.Archive(entries, { format: "zip" }).bytes();
}

export async function readZip(bytes: Uint8Array): Promise<ZipEntries> {
  const files = [...(await new Bun.Archive(bytes, { format: "zip" }).files())];
  const contents = await Promise.all(files.map(([, file]) => file.bytes()));
  return Object.fromEntries(files.map(([name], index) => [name, contents[index]!]));
}

export async function unzipBounded(
  bytes: Uint8Array,
  limits: ZipExtractionLimits,
): Promise<ZipEntries> {
  preflightZip(bytes, limits);
  return readZip(bytes);
}
