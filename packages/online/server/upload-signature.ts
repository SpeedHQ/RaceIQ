import { createPrivateKey, sign } from "node:crypto";
import { type UploadRequest, uploadSignatureText } from "@speedhq/live-client";

/** Signs an upload with the key that only release builds carry. Other builds send no signature. */
export function signUpload(accountId: string, upload: UploadRequest, key = process.env.RACEIQ_UPLOAD_SIGNING_KEY): string | undefined {
  if (!key) return undefined;
  return sign(null, Buffer.from(uploadSignatureText(accountId, upload)), createPrivateKey({ key: Buffer.from(key, "base64"), format: "der", type: "pkcs8" })).toString("base64url");
}
