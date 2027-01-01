import { createPrivateKey, sign } from "node:crypto";
import type { WorkerUploadRequest } from "./worker-api";

/** Signs an upload with the key that only release builds carry. Other builds send no signature. The leaderboard server builds the same text. */
export function signUpload(accountId: string, upload: WorkerUploadRequest, key = process.env.RACEIQ_UPLOAD_SIGNING_KEY): string | undefined {
  if (!key) return undefined;
  const text = JSON.stringify(["raceiq-upload-1", accountId, upload.idempotencyKey, upload.gameId, upload.carId, upload.trackId, upload.layoutId,
    upload.lapTimeMs, upload.bytes, upload.sha256, upload.setup?.sha256 ?? "", upload.appVersion]);
  return sign(null, Buffer.from(text), createPrivateKey({ key: Buffer.from(key, "base64"), format: "der", type: "pkcs8" })).toString("base64url");
}
