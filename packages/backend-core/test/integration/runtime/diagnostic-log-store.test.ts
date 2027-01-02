import { describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDiagnosticLogStore } from "@raceiq/backend-core/runtime/diagnostic-log-store";

describe("diagnostic log store", () => {
  test("preserves restart markers and oversized lines", () => {
    const directory = mkdtempSync(join(tmpdir(), "raceiq-log-"));
    let clock = Date.parse("2026-01-01T00:00:00.000Z");
    const store = createDiagnosticLogStore({ directory, now: () => clock, maxFileBytes: 32 });
    store.startRun(); store.write("first\n"); store.write("x".repeat(64) + "\n");
    clock += 1_000;
    createDiagnosticLogStore({ directory, now: () => clock, maxFileBytes: 32 }).startRun();
    const text = createDiagnosticLogStore({ directory, now: () => clock, maxFileBytes: 32 }).readRetainedText();
    expect(text).toContain("RaceIQ started");
    expect(text).toContain("first");
    expect(text).toContain("x".repeat(64));
  });

  test("retains more than 64 rotations across restarts and prunes only expired files", () => {
    const directory = mkdtempSync(join(tmpdir(), "raceiq-retention-"));
    const clock = Date.now();
    const options = { directory, now: () => clock, maxFileBytes: 32 };
    try {
      const store = createDiagnosticLogStore(options);
      store.write("recent-sentinel\n");
      for (let i = 0; i < 66; i++) store.write(`rotation-${i}-${"x".repeat(32)}\n`);
      expect(store.readRetainedText()).toContain("recent-sentinel");
      const rotatedPaths = readdirSync(directory)
        .filter((name) => name !== "raceiq.log")
        .map((name) => join(directory, name));
      const recent = rotatedPaths[0];
      const expired = rotatedPaths[1];
      utimesSync(recent, new Date(clock - 24 * 60 * 60 * 1000), new Date(clock - 24 * 60 * 60 * 1000));
      utimesSync(expired, new Date(clock - 26 * 60 * 60 * 1000), new Date(clock - 26 * 60 * 60 * 1000));
      const restarted = createDiagnosticLogStore(options);
      restarted.startRun();
      expect(existsSync(recent)).toBe(true);
      expect(existsSync(expired)).toBe(false);
      expect(restarted.readRetainedText()).toContain("rotation-65-");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("leaves expired rotations alone until the next rotation", () => {
    const directory = mkdtempSync(join(tmpdir(), "raceiq-prune-"));
    const clock = Date.now();
    try {
      const store = createDiagnosticLogStore({ directory, now: () => clock, maxFileBytes: 64 });
      store.startRun();
      const expired = join(directory, "raceiq-2020-expired.log");
      writeFileSync(expired, "old\n");
      utimesSync(expired, new Date(clock - 26 * 60 * 60 * 1000), new Date(clock - 26 * 60 * 60 * 1000));
      store.write("short\n");
      expect(existsSync(expired)).toBe(true);
      store.write(`${"x".repeat(64)}\n`);
      expect(existsSync(expired)).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("follows the active file after another writer grows, rotates or deletes it", () => {
    const directory = mkdtempSync(join(tmpdir(), "raceiq-shared-"));
    const active = join(directory, "raceiq.log");
    let clock = Date.now();
    try {
      const store = createDiagnosticLogStore({ directory, now: () => clock, maxFileBytes: 100 });
      store.write("before\n");

      renameSync(active, join(directory, "raceiq-2026-other.log"));
      appendFileSync(active, "other writer\n");
      clock += 1_000;
      store.write("after rotation\n");
      expect(readFileSync(active, "utf8")).toBe("other writer\nafter rotation\n");

      appendFileSync(active, `${"y".repeat(100)}\n`);
      clock += 1_000;
      store.write("after growth\n");
      expect(readFileSync(active, "utf8")).toBe("after growth\n");

      rmSync(active);
      clock += 1_000;
      store.write("after deletion\n");
      expect(readFileSync(active, "utf8")).toBe("after deletion\n");

      const text = store.readRetainedText();
      for (const line of ["before", "other writer", "after rotation", "y".repeat(100), "after deletion"]) expect(text).toContain(line);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("keeps every line of threads that log and rotate together, and of a process killed right after logging", async () => {
    const directory = mkdtempSync(join(tmpdir(), "raceiq-writers-"));
    const script = join(directory, "writer.ts");
    const modulePath = join(import.meta.dir, "../../../runtime/diagnostic-log-store.ts");
    writeFileSync(script, `
      import { Worker, isMainThread, workerData } from "node:worker_threads";
      import { createDiagnosticLogStore } from ${JSON.stringify(modulePath)};
      const store = createDiagnosticLogStore({ directory: ${JSON.stringify(directory)}, maxFileBytes: 1024 });
      store.startRun();
      const write = (name) => { for (let i = 0; i < 1000; i++) store.write(name + "-" + i + ";\\n"); };
      if (isMainThread) {
        const workers = ["b", "c"].map((name) => new Worker(import.meta.path, { workerData: name }));
        const exits = workers.map((worker) => new Promise((resolve) => worker.once("exit", resolve)));
        write("a");
        await Promise.all(exits);
        store.write("last words;\\n");
        process.kill(process.pid, "SIGKILL");
      } else write(workerData);
    `);
    try {
      const child = Bun.spawn([process.execPath, script], { stdout: "ignore", stderr: "pipe" });
      const stderr = await new Response(child.stderr).text();
      await child.exited;
      expect(stderr).toBe("");
      const rotated = readdirSync(directory).filter((name) => name.startsWith("raceiq-"));
      expect(rotated.length).toBeGreaterThan(1);
      const lines = createDiagnosticLogStore({ directory }).readRetainedText().split("\n").filter((line) => line && !line.startsWith("==="));
      const expected = ["a", "b", "c"].flatMap((name) => Array.from({ length: 1000 }, (_, i) => `${name}-${i};`));
      expect(lines.toSorted()).toEqual([...expected, "last words;"].toSorted());
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
