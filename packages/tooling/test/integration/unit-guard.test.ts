import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { unitRuleErrors } from "../check-shards";
import { unitTimeReport } from "../unit-times";

const repo = resolve(import.meta.dir, "../../../..");
const database = JSON.stringify(resolve(repo, "packages/db/index.ts"));
const sqliteClient = JSON.stringify(Bun.resolveSync("@libsql/client/sqlite3", resolve(repo, "packages/db")));
const root = mkdtempSync(resolve(tmpdir(), "raceiq-unit-guard-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Runs one file with the guard and returns the names of its failed tests with the whole output. */
function runGuarded(name: string, source: string): { failed: string[]; output: string; exitCode: number } {
  const directory = resolve(root, name, "test/unit");
  const data = resolve(root, name, "data");
  mkdirSync(directory, { recursive: true });
  mkdirSync(data);
  writeFileSync(resolve(directory, "sample.test.ts"), source);
  const config = resolve(root, name, "bunfig.toml");
  const guard = resolve(import.meta.dir, "../unit-guard.ts").replaceAll("\\", "/");
  writeFileSync(config, `[test]\npreload = ["${guard}"]\n`);
  const child = Bun.spawnSync([process.execPath, "test", `--config=${config}`, "./test/unit/sample.test.ts"], {
    cwd: resolve(root, name),
    env: { ...process.env, DATA_DIR: data, RACEIQ_DISABLE_DATABASE: "1", RACEIQ_UNIT_TESTS: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = `${child.stdout}${child.stderr}`;
  return { failed: [...output.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+ms\])?\r?$/gm)].map(([, title]) => title!), output, exitCode: child.exitCode ?? 1 };
}

const FORBIDDEN: Record<string, string> = {
  "Bun.serve": "Bun.serve({ fetch: () => new Response() })",
  "Bun.listen": 'Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })',
  "Bun.connect": 'Bun.connect({ hostname: "127.0.0.1", port: 9, socket: { data() {} } })',
  "Bun.udpSocket": "Bun.udpSocket({})",
  "Bun.spawn": 'Bun.spawn(["bun"])',
  "Bun.spawnSync": 'Bun.spawnSync(["bun"])',
  "Bun.write": 'Bun.write("bun-write.txt", "")',
  "fetch": 'fetch("http://127.0.0.1:9")',
  "Worker": 'new Worker("worker.ts")',
  "WebSocket": 'new WebSocket("ws://127.0.0.1:9")',
  "child_process.spawn": 'spawn("bun")',
  "child_process.execFileSync": 'execFileSync("bun")',
  "worker_threads.Worker": 'new ThreadWorker("worker.ts")',
  "net.createServer": "createServer()",
  "dgram.createSocket": 'createSocket("udp4")',
  "http.request": 'request("http://127.0.0.1:9")',
  "fs.writeFileSync": 'writeFileSync("write.txt", "")',
  "fs.openSync": 'openSync("open.txt", "w")',
  "fs/promises.writeFile": 'writeFile("write.txt", "")',
  "Using a SQLite database (select 1)": 'createClient({ url: ":memory:" }).execute("select 1")',
  "The database": "database.run('select 1')",
};

test("every forbidden call fails its test and names the call, the file and the right folder, even when the error is caught", () => {
  const { failed, output, exitCode } = runGuarded("forbidden", `
    import { test } from "bun:test";
    import { execFileSync, spawn } from "node:child_process";
    import { createSocket } from "node:dgram";
    import { openSync, writeFileSync } from "node:fs";
    import { writeFile } from "node:fs/promises";
    import { request } from "node:http";
    import { createServer } from "node:net";
    import { Worker as ThreadWorker } from "node:worker_threads";
    import { createClient } from ${sqliteClient};
    import { db as database } from ${database};
    ${Object.entries(FORBIDDEN).map(([name, call]) => `test(${JSON.stringify(name)}, async () => { try { await (${call}); } catch {} });`).join("\n")}
  `);
  expect(failed).toEqual(Object.keys(FORBIDDEN));
  for (const name of Object.keys(FORBIDDEN)) {
    expect(output).toContain(`test/unit/sample.test.ts: ${name} is not allowed in unit tests. Move this file to test/integration.`);
  }
  expect(exitCode).not.toBe(0);
});

test("reading files, own fakes, embedded data and the product log stay allowed", () => {
  const { failed, output, exitCode } = runGuarded("allowed", `
    import { expect, spyOn, test } from "bun:test";
    import { createClient } from ${sqliteClient};
    import { appendFileSync, mkdirSync, openSync, closeSync, readFileSync } from "node:fs";
    import { join } from "node:path";
    test("read", () => { closeSync(openSync(import.meta.path, "r")); expect(readFileSync(import.meta.path, "utf8")).toContain("read"); });
    test("fake", async () => {
      const fake = spyOn(globalThis, "fetch").mockResolvedValue(new Response("fake"));
      expect(await (await fetch("http://127.0.0.1:9")).text()).toBe("fake");
      fake.mockRestore();
    });
    test("data", async () => { expect(await (await fetch("data:text/plain,embedded")).text()).toBe("embedded"); });
    test("a store that is created but never used", () => { createClient({ url: "file:unused.db" }).close(); });
    test("log", () => { mkdirSync(process.env.DATA_DIR!, { recursive: true }); appendFileSync(join(process.env.DATA_DIR!, "raceiq.log"), "line"); });
  `);
  expect(failed, output).toEqual([]);
  expect(exitCode, output).toBe(0);
});

test("the shard check rejects module mocks and database drivers in unit files", () => {
  const owner = resolve(root, "static/packages/owner");
  mkdirSync(resolve(owner, "test/unit"), { recursive: true });
  mkdirSync(resolve(owner, "test/integration"), { recursive: true });
  writeFileSync(resolve(root, "static/package.json"), JSON.stringify({ private: true, workspaces: ["packages/*"] }));
  writeFileSync(resolve(owner, "package.json"), JSON.stringify({ name: "@fixture/owner" }));
  const write = (file: string, source: string) => writeFileSync(resolve(owner, "test", file), source);
  write("unit/mock.test.ts", 'mock.module("x", () => ({}));');
  write("unit/driver.test.ts", 'import { createClient } from "@libsql/client";');
  write("unit/fine.test.ts", 'import type { Client } from "@libsql/client";\n// mock.module("x") would leak.\n');
  write("integration/mock.test.ts", 'mock.module("x", () => ({}));');
  expect(unitRuleErrors(resolve(root, "static")).map((error) => error.split(":")[0]!).sort())
    .toEqual(["packages/owner/test/unit/driver.test.ts", "packages/owner/test/unit/mock.test.ts"]);
});

test("the time report lists only slow files and says when the total is over the budget", () => {
  const directory = resolve(root, "times");
  mkdirSync(directory);
  const report = (name: string, slow: number) => writeFileSync(resolve(directory, name), [
    '<testsuites name="bun test" time="99">',
    `  <testsuite name="slow" file="a\\slow.test.ts" tests="1" time="${slow}" hostname="">`,
    `    <testsuite name="inner" file="a\\slow.test.ts" tests="1" time="0.5" hostname="">`,
    '  <testsuite name="fast" file="a/fast.test.ts" tests="1" time="0.4" hostname="">',
  ].join("\n"));
  expect(unitTimeReport(resolve(root, "no-reports"))).toBe("");
  report("one.xml", 2.04);
  expect(unitTimeReport(directory)).toContain("Unit files took 2.4 s in total.\n");
  expect(unitTimeReport(directory)).toContain("- `a/slow.test.ts`: 2.0 s");
  expect(unitTimeReport(directory)).not.toContain("fast.test.ts");
  report("one.xml", 90);
  expect(unitTimeReport(directory)).toContain("over the budget of 90 s");
});
