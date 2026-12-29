import { expect, test } from "bun:test";
import { createStartupStageRunner, defineStartupStage, orderStartupStages, registerStartupStage } from "../../../src/runtime/startup-stage-runner";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

test("registry keys determine stage identity and explicit order overrides registration order", async () => {
  const called: string[] = [];
  const registry = {
    successor: registerStartupStage({
      name: "successor",
      run: async () => { called.push("successor"); return { complete: true }; },
      isComplete: (result) => result.complete,
      blockedReason: () => "pending",
    }),
    prerequisite: registerStartupStage({
      name: "prerequisite",
      run: async () => { called.push("prerequisite"); return 0; },
      isComplete: (count) => count === 0,
      blockedReason: () => "pending",
    }),
  };
  const entered: string[] = [];
  const runner = createStartupStageRunner(orderStartupStages(registry, ["prerequisite", "successor"]), () => {}, async (stage) => { entered.push(stage.id); });
  try {
    expect(await runner.run()).toBe(true);
    expect(called).toEqual(["prerequisite", "successor"]);
    expect(entered).toEqual(["prerequisite", "successor"]);
  } finally { await runner.stop(); }
});

test("invalid registry orders reject before any stage is constructed or executed", () => {
  let constructed = 0;
  const registry = {
    first: <const Id extends string>(id: Id) => {
      constructed++;
      return defineStartupStage({ id, name: id, run: async () => 0, isComplete: (count) => count === 0, blockedReason: () => "pending" });
    },
    next: registerStartupStage({ name: "next", run: async () => true, isComplete: (complete) => complete, blockedReason: () => "pending" }),
  };
  expect(() => orderStartupStages(registry, ["first", "first", "next"])).toThrow("Duplicate startup stage: first");
  expect(() => orderStartupStages(registry, ["first"])).toThrow("Missing startup stage: next");
  // @ts-expect-error Unknown keys are also rejected at compile time.
  expect(() => orderStartupStages(registry, ["first", "unknown", "next"])).toThrow("Unknown startup stage: unknown");
  // @ts-expect-error Inherited object properties are not registered stages.
  expect(() => orderStartupStages(registry, ["first", "toString", "next"])).toThrow("Unknown startup stage: toString");
  expect(constructed).toBe(0);
});

for (const status of ["pending", "running", "partial", "failed", "interrupted"] as const) {
  test(`${status} prerequisite blocks every startup successor`, async () => {
    const called: string[] = [];
    const stages = [
      defineStartupStage({ id: "first", name: "first", run: async () => { called.push("first"); return { status }; }, isComplete: (result) => String(result.status) === "complete", blockedReason: (result) => result.status }),
      defineStartupStage({ id: "next", name: "next", run: async () => { called.push("next"); return 0; }, isComplete: (count) => count === 0, blockedReason: () => "pending repair" }),
    ];
    const runner = createStartupStageRunner(stages, () => {});
    try {
      expect(await runner.run()).toBe(false);
      expect(called).toEqual(["first"]);
      expect(await runner.getState()).toEqual({ state: "waiting", stage: "first", reason: status });
    } finally { await runner.stop(); }
  });
}

test("duplicate admissions coalesce; stop settles active repair before suppressing successors", async () => {
  const entered = deferred<void>();
  const release = deferred<number>();
  const called: string[] = [];
  const runner = createStartupStageRunner([
    defineStartupStage({ id: "active", name: "active", run: async () => { entered.resolve(); return release.promise; }, isComplete: (count) => count === 0, blockedReason: () => "repairs remain", onComplete: () => { called.push("complete"); } }),
    defineStartupStage({ id: "next", name: "next", run: async () => { called.push("next"); return 0; }, isComplete: (count) => count === 0, blockedReason: () => "pending" }),
  ], () => {});
  try {
    const admitted = runner.run();
    await entered.promise;
    expect(runner.run()).toBe(admitted);
    let stopped = false;
    const stop = runner.stop();
    void stop.then(() => { stopped = true; });
    expect(runner.stop()).toBe(stop);
    await Promise.resolve();
    expect(stopped).toBe(false);
    release.resolve(0);
    expect(await admitted).toBe(false);
    await stop;
    expect(called).toEqual([]);
    expect(await runner.getState()).toEqual({ state: "stopped" });
  } finally { release.resolve(0); await runner.stop(); }
});

for (const failureAt of ["repair", "entry", "completion"] as const) {
  test(`thrown ${failureAt} failure retains its exact stage and disposes on stop`, async () => {
    const failures: Array<{ stage: string; reason: string; kind: string }> = [];
    const called: string[] = [];
    const runner = createStartupStageRunner([
      defineStartupStage({
        id: "historical", name: "Historical session reconciliation",
        run: async () => { called.push("repair"); if (failureAt === "repair") throw new Error("capture read failed"); return 0; },
        isComplete: (count) => count === 0,
        blockedReason: () => "repairs remain",
        onComplete: () => { if (failureAt === "completion") throw new Error("capture read failed"); },
      }),
      defineStartupStage({ id: "dashboard", name: "dashboard", run: async () => { called.push("dashboard"); return 0; }, isComplete: (count) => count === 0, blockedReason: () => "pending" }),
    ], (stage, reason, kind) => { failures.push({ stage: stage.id, reason, kind }); }, async () => { if (failureAt === "entry") throw new Error("capture read failed"); });
    try {
      expect(await runner.run()).toBe(false);
      expect(failures).toEqual([{ stage: "historical", reason: "capture read failed", kind: "failed" }]);
      expect(await runner.getState()).toEqual({ state: "failed", stage: "historical", reason: "capture read failed" });
      expect(called).not.toContain("dashboard");
      if (failureAt === "entry") expect(called).toEqual([]);
    } finally { await runner.stop(); }
    expect(await runner.getState()).toEqual({ state: "stopped" });
  });
}

test("stop at repair-entry barrier never starts the repair", async () => {
  const entered = deferred<void>();
  const release = deferred<void>();
  let repairs = 0;
  const runner = createStartupStageRunner([
    defineStartupStage({ id: "historical", name: "historical", run: async () => { repairs++; return 0; }, isComplete: (count) => count === 0, blockedReason: () => "pending" }),
  ], () => {}, async () => { entered.resolve(); await release.promise; });
  try {
    const running = runner.run();
    await entered.promise;
    const stop = runner.stop();
    release.resolve();
    expect(await running).toBe(false);
    await stop;
    expect(repairs).toBe(0);
  } finally { release.resolve(); await runner.stop(); }
});

test("failure settling during stop still drains and cannot launch the next stage", async () => {
  const entered = deferred<void>();
  const release = deferred<number>();
  let successors = 0;
  const runner = createStartupStageRunner([
    defineStartupStage({ id: "historical", name: "historical", run: async () => { entered.resolve(); return release.promise; }, isComplete: (count) => count === 0, blockedReason: () => "pending" }),
    defineStartupStage({ id: "dashboard", name: "dashboard", run: async () => { successors++; return 0; }, isComplete: (count) => count === 0, blockedReason: () => "pending" }),
  ], () => {});
  try {
    const running = runner.run();
    await entered.promise;
    const stop = runner.stop();
    release.reject(new Error("SQL statement rejected during shutdown"));
    expect(await running).toBe(false);
    await stop;
    expect(successors).toBe(0);
    expect(await runner.getState()).toEqual({ state: "stopped" });
  } finally { release.resolve(0); await runner.stop(); }
});

test("independent stages still run after a blocked stage without un-blocking the queue", async () => {
  const called: string[] = [];
  const runner = createStartupStageRunner([
    defineStartupStage({ id: "historical", name: "historical", run: async () => { called.push("historical"); return 1; }, isComplete: (count) => count === 0, blockedReason: () => "repairs remain" }),
    defineStartupStage({ id: "dependent", name: "dependent", run: async () => { called.push("dependent"); return 0; }, isComplete: () => true, blockedReason: () => "" }),
    defineStartupStage({ id: "tail", name: "tail", independent: true, run: async () => { called.push("tail"); return 0; }, isComplete: () => true, blockedReason: () => "" }),
  ], () => {});
  try {
    expect(await runner.run()).toBe(false);
    expect(called).toEqual(["historical", "tail"]);
  } finally { await runner.stop(); }
});
