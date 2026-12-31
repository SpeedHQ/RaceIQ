import { describe, expect, test } from "bun:test";
import type { LoadedReplayPart, ReplayPartsResponse, ReplaySummaryResponse } from "@raceiq/lap-replay-contracts";
import { keepsShownParts, partIndexAt, ReplayPartsLoader, shownReplay, type ReplayPartsState } from "../../src/hooks/replay-parts-loader";

const PART_SECONDS = 10;

function replayList(count: number): ReplayPartsResponse {
  return {
    revision: "first", frameCount: count * 100, requestedSemanticIds: [], sectorTimes: null, sectorStarts: null, maximumGapSeconds: null,
    parts: Array.from({ length: count }, (_, index) => ({ firstFrame: index * 100, frameCount: 100, startSeconds: index * PART_SECONDS, endSeconds: (index + 1) * PART_SECONDS })),
  };
}

function startLoader(count: number, focused: number) {
  const requests: (number | "summary")[] = [];
  const pending = new Map<number | "summary", { promise: Promise<never>; resolve: (value: never) => void; reject: (error: Error) => void; signal: AbortSignal }>();
  let state: ReplayPartsState | undefined;
  let outdated = 0;
  const wait = (key: number | "summary", signal: AbortSignal) => {
    requests.push(key);
    const { promise, resolve, reject } = Promise.withResolvers<never>();
    pending.set(key, { promise, resolve, reject, signal });
    return promise;
  };
  const loader = new ReplayPartsLoader(replayList(count), focused, { part: wait, summary: (signal) => wait("summary", signal) },
    (next) => { state = next; }, () => { outdated++; });
  loader.start();
  const settle = async (key: number | "summary", error?: Error) => {
    const { promise, resolve, reject } = pending.get(key)!;
    if (error) reject(error);
    else resolve((key === "summary" ? { insights: [] } satisfies ReplaySummaryResponse : { buffer: new ArrayBuffer(0) } as LoadedReplayPart) as never);
    await Promise.allSettled([promise]);
    await Bun.sleep(0);
  };
  return { loader, requests, settle, aborted: (key: number | "summary") => pending.get(key)!.signal.aborted, state: () => state!, outdated: () => outdated };
}

describe("loading a replay in parts", () => {
  test("loads from the cursor to the end, then backwards, then the findings", async () => {
    const { requests, settle, state } = startLoader(5, 2);
    expect(requests).toEqual([2, 3, 4]);
    await settle(2);
    expect(requests).toEqual([2, 3, 4, 1]);
    await settle(3);
    expect(requests).toEqual([2, 3, 4, 1, 0]);
    await settle(4);
    expect(requests.at(-1)).toBe("summary");
    await settle(0);
    await settle(1);
    await settle("summary");
    expect(state().source.parts.every(Boolean)).toBe(true);
    expect(state().source.summary).toEqual({ insights: [] });
  });

  test("a jump asks for the new position first and drops what is no longer next", async () => {
    const { loader, requests, aborted, settle, state } = startLoader(8, 0);
    loader.focus(6);
    expect(requests.slice(3)).toEqual([6, 7, 5]);
    expect([0, 1, 2].map(aborted)).toEqual([true, true, true]);
    await settle(0);
    expect(state().focused).toBe(6);
    expect(state().source.parts.some(Boolean)).toBe(false);
  });

  test("moving on to a part that is already on its way drops nothing", () => {
    const { loader, requests, aborted } = startLoader(8, 0);
    loader.focus(1);
    expect(requests).toEqual([0, 1, 2]);
    expect(aborted(0)).toBe(false);
  });

  test("a part that fails once loads without an error", async () => {
    const { requests, settle, state } = startLoader(3, 0);
    await settle(1, new Error("dropped"));
    expect(requests.filter((key) => key === 1)).toHaveLength(2);
    await settle(1);
    expect(state().error).toBeNull();
    expect(state().failedParts).toEqual([]);
    expect(Boolean(state().source.parts[1])).toBe(true);
  });

  test("a part that keeps failing leaves the others and loads again on request", async () => {
    const { loader, requests, settle, state } = startLoader(3, 0);
    await settle(1, new Error("unreadable"));
    await settle(1, new Error("unreadable"));
    await settle(0);
    await settle(2);
    expect(state().failedParts).toEqual([1]);
    expect(state().source.parts.map(Boolean)).toEqual([true, false, true]);
    loader.retry();
    expect(state().failedParts).toEqual([]);
    expect(requests.at(-1)).toBe(1);
  });

  test("asks for a new list when the recording changed and stops the rest", async () => {
    const { settle, aborted, outdated, requests, state, loader } = startLoader(5, 0);
    await settle(1, Object.assign(new Error("changed"), { code: "REPLAY_CHANGED" }));
    expect(outdated()).toBe(1);
    expect([aborted(0), aborted(2)]).toEqual([true, true]);
    expect(requests).toEqual([0, 1, 2]);
    loader.fail(new Error("still the same"));
    expect(state().failedParts).toEqual([0, 1, 2, 3, 4]);
  });

  test("after a change of the recording, the old parts stay until the part under the moved cursor arrives", async () => {
    const before = startLoader(5, 1);
    await before.settle(1);
    const after = startLoader(5, 1);
    after.loader.focus(4);
    expect(keepsShownParts(before.state(), after.state())).toBe(true);
    await after.settle(4);
    expect(keepsShownParts(before.state(), after.state())).toBe(false);
  });

  test("moving to a part that has already arrived ends the wait for the new recording", async () => {
    const before = startLoader(5, 1);
    await before.settle(1);
    const after = startLoader(5, 1);
    await after.settle(3);
    expect(keepsShownParts(before.state(), after.state())).toBe(true);
    after.loader.focus(3);
    expect(keepsShownParts(before.state(), after.state())).toBe(false);
  });

  test("a deleted lap stops loading and replaces the parts already shown", async () => {
    const { settle, aborted, outdated, state } = startLoader(5, 0);
    await settle(0);
    expect(shownReplay(state(), null).source).not.toBeNull();
    const missing = Object.assign(new Error("Lap not found"), { code: "LAP_NOT_FOUND" });
    await settle(1, missing);
    expect(shownReplay(state(), null)).toEqual({ source: null, error: missing });
    expect([aborted(2), aborted(3)]).toEqual([true, true]);
    expect(outdated()).toBe(0);
  });

  test("stopping aborts every request", () => {
    const { loader, aborted } = startLoader(5, 0);
    loader.stop();
    expect([0, 1, 2].map(aborted)).toEqual([true, true, true]);
  });

  test("a moment belongs to the part that starts before it", () => {
    const list = replayList(3);
    expect([-1, 0, 9.99, 10, 99].map((seconds) => partIndexAt(list, seconds))).toEqual([0, 0, 0, 1, 2]);
  });
});
