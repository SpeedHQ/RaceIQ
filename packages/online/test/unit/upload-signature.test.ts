import { expect, test } from "bun:test";
import { generateKeyPairSync, verify } from "node:crypto";
import { signUpload } from "../../server/upload-signature";

const upload = { idempotencyKey: "0b6f7c1e-0000-4000-8000-000000000001", gameId: "ac-evo" as const, carId: "car", trackId: "Spa", layoutId: "", lapTimeMs: 140_000, bytes: 64, sha256: "a".repeat(64), appVersion: "1.4.0" };

test("a build without the key sends no signature", () => {
  expect(signUpload("owner", upload, "")).toBeUndefined();
});

test("a release build signs the account and every detail of the lap", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const signature = signUpload("owner", { ...upload, setup: { content: "eA==", sha256: "b".repeat(64) } }, privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"))!;
  const text = `["raceiq-upload-1","owner","${upload.idempotencyKey}","ac-evo","car","Spa","",140000,64,"${"a".repeat(64)}","${"b".repeat(64)}","1.4.0"]`;
  expect(verify(null, Buffer.from(text), publicKey, Buffer.from(signature, "base64url"))).toBe(true);
});
