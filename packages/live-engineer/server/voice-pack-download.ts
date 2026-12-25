import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MAX_VOICE_PACK_ARCHIVE_BYTES = 128 * 1024 * 1024;
const VOICE_PACK_FETCH_TIMEOUT_MS = 30_000;
const VOICE_PACK_ARCHIVE_TIMEOUT_MS = 10 * 60_000;
const SHA = /^[a-f0-9]{64}$/;

export type VoicePackFetch = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => Promise<Response>;

export function voicePackFetchSignal(timeoutMs = VOICE_PACK_FETCH_TIMEOUT_MS): AbortSignal {
  return AbortSignal.timeout(timeoutMs);
}

function voicePackMetadataUrl(archiveUrl: string): string {
  return archiveUrl.replace(/\.zip$/i, ".json");
}

async function fetchVoicePackSha256(metadataUrl: string, fetchImpl: VoicePackFetch): Promise<string> {
  const response = await fetchImpl(metadataUrl, { headers: { Accept: "application/json" }, signal: voicePackFetchSignal() });
  if (!response.ok) throw new Error(`Voice package metadata request failed (${response.status})`);
  const metadata: unknown = await response.json();
  const sha256 = metadata && typeof metadata === "object" ? (metadata as Record<string, unknown>).sha256 : undefined;
  if (typeof sha256 !== "string" || !SHA.test(sha256)) throw new Error("Voice package metadata has no valid SHA-256");
  return sha256;
}

export type VoicePackDownloadProgress = (receivedBytes: number, totalBytes: number | null) => void;

export async function downloadBoundedResponse(response: Response, path: string, onProgress?: VoicePackDownloadProgress, maxBytes = MAX_VOICE_PACK_ARCHIVE_BYTES): Promise<void> {
  const declaredLength = Number(response.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) throw new Error("Download archive exceeds size limit");
  const expectedBytes = Number.isFinite(declaredLength) && declaredLength > 0 ? declaredLength : null;
  const output = await open(path, "w");
  const reader = response.body?.getReader();
  try {
    if (!reader) return;
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error("Download archive exceeds size limit");
      }
      let offset = 0;
      while (offset < value.byteLength) {
        const { bytesWritten } = await output.write(value, offset, value.byteLength - offset, null);
        if (bytesWritten === 0) throw new Error("Unable to write voice package archive");
        offset += bytesWritten;
      }
      onProgress?.(totalBytes, expectedBytes);
    }
  } finally {
    reader?.releaseLock();
    await output.close();
  }
}

export async function withVerifiedVoicePackArchive<T>(
  archiveUrl: string,
  fetchImpl: VoicePackFetch,
  expectedSha256: string | undefined,
  use: (archivePath: string, sha256: string) => Promise<T>,
  onProgress?: VoicePackDownloadProgress,
): Promise<T> {
  const sha256 = expectedSha256 ?? await fetchVoicePackSha256(voicePackMetadataUrl(archiveUrl), fetchImpl);
  const response = await fetchImpl(archiveUrl, { signal: voicePackFetchSignal(VOICE_PACK_ARCHIVE_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Voice package download failed (${response.status})`);
  const temporary = await mkdtemp(join(tmpdir(), "raceiq-live-engineer-"));
  try {
    const archive = join(temporary, "package.zip");
    await downloadBoundedResponse(response, archive, onProgress);
    return await use(archive, sha256);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
