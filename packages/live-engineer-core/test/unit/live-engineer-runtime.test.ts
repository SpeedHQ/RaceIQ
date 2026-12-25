import { expect, test } from "bun:test";
import { LiveEngineerRuntime, type LiveEngineerRuntimeCandidate } from "@raceiq/live-engineer-core/live-engineer-runtime";
const candidate = (id: string, priority: "high" | "normal" | "low" = "normal"): LiveEngineerRuntimeCandidate => ({ candidateId: id, actionKey: "opponent-pace-status", cooldownGroup: "opponent-pace", sourceFactIds: ["fact"], policyVersion: "opponent-pace-v1", renderParameters: { relation: "within-class-pace", scope: "class", playerLapNumber: 1, playerLapTimeMs: 60_100, benchmarkLapTimeMs: 60_000, deltaMs: 100, benchmarkKind: "session-best" }, sessionId: "s", timelineEpoch: 1, sourceSequence: Number(id), priority, createdSessionTimeMs: 0, expiresSessionTimeMs: 10_000 });
test("bounds queue and selects priority order", () => { let now = 0; const selected: string[] = []; const runtime = new LiveEngineerRuntime({ now: () => now, maxQueue: 2, onSelected: (c) => selected.push(c.candidateId) }); runtime.reset("s", 1); runtime.submit(candidate("1", "low")); runtime.submit(candidate("2", "high")); runtime.submit(candidate("3", "normal")); runtime.selectNext(); expect(selected).toEqual(["2"]); expect(runtime.pendingCount).toBe(1); now = 11_000; expect(runtime.selectNext()).toBeNull(); });

test("onChange fires on submit, selectReady and reset only when state changes", () => {
  let changes = 0;
  const runtime = new LiveEngineerRuntime({ now: () => 0, onChange: () => { changes++; } });
  runtime.reset("s", 1);
  expect(changes).toBe(0);
  runtime.submit(candidate("1"));
  expect(changes).toBe(1);
  expect(runtime.pending.map((c) => c.candidateId)).toEqual(["1"]);
  runtime.selectReady();
  expect(changes).toBe(2);
  runtime.selectReady();
  expect(changes).toBe(2);
  runtime.submit({ ...candidate("2"), cooldownGroup: "other" });
  expect(changes).toBe(3);
  runtime.reset("s", 2);
  expect(changes).toBe(4);
  runtime.clear();
  expect(changes).toBe(4);
});

const fastest = (id: string): LiveEngineerRuntimeCandidate => ({ ...candidate(id), renderParameters: { ...candidate(id).renderParameters, relation: "fastest-in-class" } as LiveEngineerRuntimeCandidate["renderParameters"] });

test("cooldown blocks the same group until it expires", () => {
  let now = 0;
  const runtime = new LiveEngineerRuntime({ now: () => now });
  runtime.reset("s", 1);
  expect(runtime.submit(candidate("1")).reason).toBe("selected");
  runtime.selectNext();
  now = 1_000;
  expect(runtime.submit(candidate("2")).reason).toBe("cooldown-active");
  now = 60_000;
  expect(runtime.submit({ ...candidate("3"), expiresSessionTimeMs: 70_000 }).reason).toBe("selected");
});

test("fastest-in-class bypasses an active cooldown once", () => {
  let now = 0;
  const runtime = new LiveEngineerRuntime({ now: () => now });
  runtime.reset("s", 1);
  runtime.submit(candidate("1"));
  runtime.selectNext();
  now = 1_000;
  expect(runtime.submit(fastest("2")).reason).toBe("selected");
  runtime.selectNext();
  now = 2_000;
  expect(runtime.submit(fastest("3")).reason).toBe("cooldown-active");
});

test("rejects expired, wrong-session and duplicate candidates", () => {
  const now = 10_000;
  const runtime = new LiveEngineerRuntime({ now: () => now });
  runtime.reset("s", 1);
  expect(runtime.submit({ ...candidate("1"), expiresSessionTimeMs: 10_000 }).reason).toBe("expired");
  expect(runtime.submit({ ...candidate("2"), sessionId: "other", expiresSessionTimeMs: 20_000 }).reason).toBe("wrong-session");
  expect(runtime.submit({ ...candidate("3"), timelineEpoch: 2, expiresSessionTimeMs: 20_000 }).reason).toBe("wrong-session");
  expect(runtime.submit({ ...candidate("4"), expiresSessionTimeMs: 20_000 }).reason).toBe("selected");
  expect(runtime.submit({ ...candidate("4"), cooldownGroup: "elsewhere", expiresSessionTimeMs: 20_000 }).reason).toBe("semantic-duplicate");
});

test("queued candidate that fails revalidation is context-blocked and not selected", () => {
  const reasons: string[] = [];
  const runtime = new LiveEngineerRuntime({ now: () => 0, revalidate: () => false, onDecision: (d) => reasons.push(d.reason) });
  runtime.reset("s", 1);
  runtime.submit(candidate("1"));
  expect(runtime.selectNext()).toBeNull();
  expect(reasons).toContain("context-blocked");
});

test("distinct cooldown groups do not block each other", () => {
  const runtime = new LiveEngineerRuntime({ now: () => 0 });
  runtime.reset("s", 1);
  runtime.submit(candidate("1"));
  runtime.selectNext();
  expect(runtime.submit({ ...candidate("2"), cooldownGroup: "other" }).reason).toBe("selected");
});
