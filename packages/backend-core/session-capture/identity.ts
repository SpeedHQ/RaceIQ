import { createHash } from "node:crypto";
import { gunzipBuffer } from "@raceiq/capture-formats/session/framing";
import { decodeStoredBytes, detectStoredEncoding, readStoredFile } from "@raceiq/capture-formats/session/stored-file";

export interface RawCaptureIdentity {
  bytes?: Buffer;
  contentHash: string;
  storageEncoding: "identity" | "gzip" | "zstd";
}

export function rawCaptureObjectId(sessionId: number): string {
  return `session:${sessionId}:raw-capture`;
}

function sha256ContentHash(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export function createRawCaptureIdentity(bytes: Uint8Array, storageEncoding: RawCaptureIdentity["storageEncoding"]): RawCaptureIdentity {
  const content = Buffer.from(bytes);
  return { bytes: content, contentHash: sha256ContentHash(content), storageEncoding };
}
/** Hash canonical capture bytes without retaining the file or decompressed stream. */
export async function hashRawCapture(path: string): Promise<string | undefined> {
  const file = Bun.file(path);
  if (!(await file.exists())) return undefined;
  const hash = createHash("sha256");
  for await (const chunk of readStoredFile(path)) hash.update(chunk);
  return `sha256:${hash.digest("hex")}`;
}

export async function loadRawCaptureIdentity(path: string): Promise<RawCaptureIdentity | undefined> {
  const file = Bun.file(path);
  if (!(await file.exists())) return undefined;
  if (path.toLowerCase().endsWith(".ibt")) {
    const contentHash = await hashRawCapture(path);
    return contentHash ? { contentHash, storageEncoding: "identity" } : undefined;
  }
  const stored = Buffer.from(await file.arrayBuffer());
  const encoding = detectStoredEncoding(stored);
  const bytes = encoding === "gzip" ? await gunzipBuffer(stored) : decodeStoredBytes(stored);
  return {
    bytes,
    contentHash: sha256ContentHash(bytes),
    storageEncoding: encoding === "compact" ? "identity" : encoding,
  };
}
