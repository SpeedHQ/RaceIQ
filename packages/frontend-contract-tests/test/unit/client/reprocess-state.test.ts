import { describe, expect, test } from "bun:test";
import { submitStaleSessionReprocess } from "client/src/lib/reprocess-state";

describe("submitStaleSessionReprocess", () => {
  test("returns a validated success response", async () => {
    const result = await submitStaleSessionReprocess(async () => new Response(JSON.stringify({ reprocessed: 2, failed: [], results: [] }), { status: 200 }));
    expect(result.reprocessed).toBe(2);
  });

  test("rejects non-success responses", async () => {
    await expect(submitStaleSessionReprocess(async () => new Response("no", { status: 503 }))).rejects.toThrow("status 503");
  });

  test("propagates thrown request failures", async () => {
    await expect(
      submitStaleSessionReprocess(async () => {
        throw new Error("network unavailable");
      }),
    ).rejects.toThrow("network unavailable");
  });

  test("rejects malformed success responses", async () => {
    await expect(submitStaleSessionReprocess(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))).rejects.toThrow("invalid response");
  });
});
