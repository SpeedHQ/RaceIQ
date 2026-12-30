import { expect, test } from "bun:test";
import { uploadPayloadFingerprint } from "../../server/payload";

test("payload identity hashes only submitted view bytes and tracks content changes",async()=>{
  const storage = new Uint8Array([99, 1, 2, 3, 88]);
  const submitted = storage.subarray(1, 4);
  const fingerprint = await uploadPayloadFingerprint(submitted);
  expect(fingerprint).toBe(await uploadPayloadFingerprint(new Uint8Array([1, 2, 3])));
  storage[0] = 77;
  expect(await uploadPayloadFingerprint(submitted)).toBe(fingerprint);
  submitted[1] = 9;
  expect(await uploadPayloadFingerprint(submitted)).not.toBe(fingerprint);
});
