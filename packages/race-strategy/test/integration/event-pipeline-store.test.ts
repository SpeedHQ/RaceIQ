import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { client } from "@raceiq/db";
import { listEvents, recordEvents, updateEventPayload } from "@raceiq/event-pipeline";
import { eventRoutes } from "@raceiq/event-pipeline/routes";

const sessions: number[] = [];
let sessionId = 0;
let otherSessionId = 0;

beforeAll(async () => {
  sessionId = await insertSession("car-event-pipeline", "track-event-pipeline", "acc", undefined, undefined, "mine");
  otherSessionId = await insertSession("car-event-pipeline", "track-event-pipeline", "acc", undefined, undefined, "mine");
  sessions.push(sessionId, otherSessionId);
});

afterAll(async () => {
  for (const id of sessions) await deleteSession(id);
});

const input = (dedupeKey: string, overrides: Partial<Parameters<typeof recordEvents>[0][number]> = {}) => ({
  source: "race-strategy" as const, type: "pit-stop", sessionId, lap: 4, dedupeKey, payload: { dedupeKey }, ...overrides,
});

describe("durable event store", () => {
  test("dedupes per (session, source, key) and returns only newly stored events", async () => {
    const first = await recordEvents([input("dup"), input("dup")]);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ durable: true, sessionId, lap: 4, source: "race-strategy", type: "pit-stop" });
    expect(await recordEvents([input("dup")])).toEqual([]);
    expect(await recordEvents([input("dup", { source: "race-engineer" })])).toHaveLength(1);
    expect(await recordEvents([input("dup", { sessionId: otherSessionId })])).toHaveLength(1);
  });

  test("lists in insertion order, filtered by session and source, with parsed payloads", async () => {
    const stored = await recordEvents([input("order-a", { lap: null }), input("order-b", { type: "off-plan" })]);
    const strategy = await listEvents({ sessionId, source: "race-strategy" });
    const keys = strategy.map((event) => (event.payload as { dedupeKey: string }).dedupeKey);
    expect(keys).toEqual(["dup", "order-a", "order-b"]);
    expect(strategy.map((event) => event.id)).toEqual(strategy.map((event) => event.id).slice().sort((a, b) => Number(a) - Number(b)));
    expect(strategy.at(-2)).toMatchObject({ id: stored[0]!.id, lap: null });
    expect((await listEvents({ sessionId })).map((event) => event.source)).toContain("race-engineer");
    expect((await listEvents({ sessionId, source: "race-engineer" })).every((event) => event.source === "race-engineer")).toBe(true);
    expect(await listEvents({ sessionId: 2_000_000_000 })).toEqual([]);
  });

  test("updateEventPayload replaces payload and participates in a transaction", async () => {
    await recordEvents([input("upd")]);
    await updateEventPayload(sessionId, "race-strategy", "upd", { dedupeKey: "upd", measured: true });
    const updated = (await listEvents({ sessionId, source: "race-strategy" })).find((event) => (event.payload as { dedupeKey: string }).dedupeKey === "upd");
    expect(updated?.payload).toEqual({ dedupeKey: "upd", measured: true });

    const tx = await client.transaction("write");
    try {
      await recordEvents([input("rolled-back")], tx);
      await tx.rollback();
    } finally {
      tx.close();
    }
    const keys = (await listEvents({ sessionId, source: "race-strategy" })).map((event) => (event.payload as { dedupeKey: string }).dedupeKey);
    expect(keys).not.toContain("rolled-back");
  });
});

describe("GET /api/events", () => {
  test("returns events for a session and source", async () => {
    const response = await eventRoutes.request(`/api/events?sessionId=${sessionId}&source=race-engineer`);
    expect(response.status).toBe(200);
    const body = await response.json() as Array<{ source: string }>;
    expect(body.length).toBeGreaterThan(0);
    expect(body.every((event) => event.source === "race-engineer")).toBe(true);
  });

  test("rejects a bad sessionId or source with 400", async () => {
    expect((await eventRoutes.request("/api/events?sessionId=abc")).status).toBe(400);
    expect((await eventRoutes.request("/api/events")).status).toBe(400);
    expect((await eventRoutes.request(`/api/events?sessionId=${sessionId}&source=nope`)).status).toBe(400);
  });
});
