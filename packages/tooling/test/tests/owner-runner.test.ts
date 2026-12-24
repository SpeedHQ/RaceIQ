import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { generateTurboInputs } from "../turbo-inputs";

test.each(["flat", "nested"] as const)("%s owner suites load declared preloads and isolate writable paths from inherited data", (layout) => {
  const root = mkdtempSync(resolve(tmpdir(), "raceiq-owner-runner-"));
  try {
    const inherited = resolve(root, "inherited");
    const result = resolve(root, "result.jsonl");
    mkdirSync(inherited);
    writeFileSync(resolve(inherited, "keep.txt"), "production sentinel");
    mkdirSync(resolve(root, "packages/tooling/test"), { recursive: true });
    for (const file of ["run-suite.ts", "suite-legs.ts", "check-shards.ts", "list-test-files.ts", "owners.ts"]) {
      writeFileSync(resolve(root, "packages/tooling/test", file), readFileSync(resolve(import.meta.dir, "..", file)));
    }
    mkdirSync(resolve(root, "packages/tooling/node_modules/@raceiq"), { recursive: true });
    symlinkSync(resolve(import.meta.dir, "../../../test-support"), resolve(root, "packages/tooling/node_modules/@raceiq/test-support"), "junction");
    writeFileSync(resolve(root, "package.json"), JSON.stringify({
      private: true,
      workspaces: layout === "nested" ? ["packages/*", "packages/owner/test"] : ["packages/*"],
    }));
    mkdirSync(resolve(root, "node_modules"), { recursive: true });
    symlinkSync(resolve(import.meta.dir, "../../node_modules/libsql"), resolve(root, "node_modules/libsql"), "junction");
    mkdirSync(resolve(root, "packages/owner/test"), { recursive: true });
    const testPreloads = { nonUnit: [layout === "nested" ? "./setup-db.ts" : "./test/setup-db.ts"] };
    writeFileSync(resolve(root, "packages/owner/package.json"), JSON.stringify(layout === "nested"
      ? { name: "@fixture/sdk", raceiq: { testOwner: false } }
      : { name: "@fixture/owner", raceiq: { testPreloads } }));
    if (layout === "nested") {
      writeFileSync(resolve(root, "packages/owner/test/package.json"), JSON.stringify({
        name: "@fixture/owner", raceiq: { testRoot: ".", testPreloads },
      }));
    }
    writeFileSync(resolve(root, "packages/owner/test/setup-db.ts"), `
      import Database from "libsql";
      const db = new Database(process.env.DATA_DIR + "/app.db");
      db.prepare("CREATE TABLE laps (id INTEGER PRIMARY KEY, time REAL)").run();
      db.close();
    `);
    for (const suite of ["unit", "integration"]) {
      writeFileSync(resolve(root, `packages/owner/test/${suite}-files.txt`), `packages/owner/test/${suite}.test.ts\n`);
      writeFileSync(resolve(root, `packages/owner/test/${suite}.test.ts`), `
        import { expect, test } from "bun:test";
        import Database from "libsql";
        import { appendFileSync, existsSync } from "node:fs";
        test("${suite} database behavior", () => {
          const path = process.env.DATA_DIR + "/app.db";
          expect(process.env.DATA_DIR).not.toBe(process.env.INHERITED_DATA_DIR);
          expect(process.env.DATA_DIR).toBe(process.env.RACEIQ_TEST_DATA_DIR);
          expect(existsSync(path)).toBe(${suite === "integration"});
          if (${suite === "integration"}) {
            const db = new Database(path);
            db.prepare("INSERT INTO laps (time) VALUES (88.5)").run();
            expect(db.prepare("SELECT time FROM laps").get()).toHaveProperty("time", 88.5);
            db.close();
          }
          appendFileSync(process.env.RESULT_PATH!, JSON.stringify({ suite: "${suite}", dataDir: process.env.DATA_DIR }) + "\\n");
        });
      `);
    }
    const child = Bun.spawnSync([process.execPath, "packages/tooling/test/run-suite.ts", "all", "--package", "@fixture/owner"], {
      cwd: root,
      env: { ...process.env, DATA_DIR: inherited, RACEIQ_TEST_DATA_DIR: inherited, INHERITED_DATA_DIR: inherited, RESULT_PATH: result },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(child.exitCode, child.stdout.toString() + child.stderr.toString()).toBe(0);
    const rows = readFileSync(result, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { suite: string; dataDir: string });
    expect(rows.map((row) => row.suite)).toEqual(["unit", "integration"]);
    expect(rows[0]!.dataDir).not.toBe(rows[1]!.dataDir);
    for (const row of rows) expect(existsSync(row.dataDir)).toBe(false);
    expect(readFileSync(resolve(inherited, "keep.txt"), "utf8")).toBe("production sentinel");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("owner suites launch every selected file from long Windows workspace paths", () => {
  const root = mkdtempSync(resolve(tmpdir(), "raceiq-owner-runner-long-windows-launch-"));
  try {
    const result = resolve(root, "selected.jsonl");
    mkdirSync(resolve(root, "packages/tooling/test"), { recursive: true });
    for (const file of ["run-suite.ts", "suite-legs.ts", "check-shards.ts", "list-test-files.ts", "owners.ts"]) {
      writeFileSync(resolve(root, "packages/tooling/test", file), readFileSync(resolve(import.meta.dir, "..", file)));
    }
    mkdirSync(resolve(root, "packages/tooling/node_modules/@raceiq"), { recursive: true });
    symlinkSync(resolve(import.meta.dir, "../../../test-support"), resolve(root, "packages/tooling/node_modules/@raceiq/test-support"), "junction");
    writeFileSync(resolve(root, "package.json"), JSON.stringify({ private: true, workspaces: ["packages/*"] }));
    mkdirSync(resolve(root, "packages/owner/test"), { recursive: true });
    writeFileSync(resolve(root, "packages/owner/package.json"), JSON.stringify({ name: "@fixture/owner" }));
    const files = Array.from({ length: 240 }, (_, index) =>
      `packages/owner/test/recording-contract-${String(index).padStart(4, "0")}.test.ts`);
    for (const [index, file] of files.entries()) {
      writeFileSync(resolve(root, file), `
        import { test } from "bun:test";
        import { appendFileSync } from "node:fs";
        test("selected recording contract ${index}", () => {
          appendFileSync(process.env.RESULT_PATH!, "${index}\\n");
        });
      `);
    }
    writeFileSync(resolve(root, "packages/owner/test/integration-files.txt"), `${files.join("\n")}\n`);
    const child = Bun.spawnSync([process.execPath, "packages/tooling/test/run-suite.ts", "integration", "--package", "@fixture/owner"], {
      cwd: root,
      env: { ...process.env, RESULT_PATH: result },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(child.exitCode, child.stdout.toString() + child.stderr.toString()).toBe(0);
    const executed = readFileSync(result, "utf8").trim().split("\n").map(Number).sort((left, right) => left - right);
    expect(executed).toEqual(Array.from({ length: 240 }, (_, index) => index));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each([true, false])("integration shards isolate data directories and propagate failure (fail=%p)", (fail) => {
  const root = mkdtempSync(resolve(tmpdir(), "raceiq-owner-shards-"));
  try {
    const result = resolve(root, "result.jsonl");
    mkdirSync(resolve(root, "packages/tooling/test"), { recursive: true });
    for (const file of ["run-suite.ts", "suite-legs.ts", "check-shards.ts", "list-test-files.ts", "owners.ts"]) {
      writeFileSync(resolve(root, "packages/tooling/test", file), readFileSync(resolve(import.meta.dir, "..", file)));
    }
    mkdirSync(resolve(root, "packages/tooling/node_modules/@raceiq"), { recursive: true });
    symlinkSync(resolve(import.meta.dir, "../../../test-support"), resolve(root, "packages/tooling/node_modules/@raceiq/test-support"), "junction");
    writeFileSync(resolve(root, "package.json"), JSON.stringify({ private: true, workspaces: ["packages/*"] }));
    mkdirSync(resolve(root, "packages/owner/test"), { recursive: true });
    writeFileSync(resolve(root, "packages/owner/package.json"), JSON.stringify({ name: "@fixture/owner", raceiq: { integrationShards: 2 } }));
    const names = ["a", "b", "c"];
    writeFileSync(resolve(root, "packages/owner/test/integration-files.txt"), names.map((name) => `packages/owner/test/${name}.test.ts`).join("\n"));
    for (const name of names) {
      writeFileSync(resolve(root, `packages/owner/test/${name}.test.ts`), `
        import { expect, test } from "bun:test";
        import { appendFileSync } from "node:fs";
        test("${name}", () => {
          appendFileSync(process.env.RESULT_PATH!, JSON.stringify({ name: "${name}", dataDir: process.env.DATA_DIR }) + "\\n");
          expect(${fail && name === "c"}).toBe(false);
        });
      `);
    }
    const child = Bun.spawnSync([process.execPath, "packages/tooling/test/run-suite.ts", "integration", "--package", "@fixture/owner"], {
      cwd: root,
      env: { ...process.env, RESULT_PATH: result },
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = child.stdout.toString() + child.stderr.toString();
    expect(child.exitCode, output).toBe(fail ? 1 : 0);
    expect(output).toContain("[shard 2/2]");
    const rows = readFileSync(result, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { name: string; dataDir: string });
    expect(rows.map((row) => row.name).sort()).toEqual(names);
    expect(new Set(rows.map((row) => row.dataDir)).size).toBe(names.length);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("application preload is an explicit input of its consuming suites", () => {
  const root = resolve(import.meta.dir, "../../../..");
  const config = JSON.parse(generateTurboInputs(root)) as { tasks: Record<string, { inputs?: string[] }> };
  const preload = "$TURBO_ROOT$/apps/backend/test/support/setup-app.ts";
  for (const owner of ["@raceiq/frontend-contract-tests", "@raceiq/game-lmu-tests"]) {
    for (const suite of ["test:integration", "test:e2e:recordings"]) {
      expect(config.tasks[`${owner}#${suite}`]?.inputs).toContain(preload);
    }
    expect(config.tasks[`${owner}#test:unit`]?.inputs).not.toContain(preload);
  }
  expect(config.tasks["@raceiq/frontend-contract-tests#test:tooling"]?.inputs).toContain(preload);

  const lmu = JSON.parse(readFileSync(resolve(root, "packages/game-lmu/turbo.json"), "utf8")) as {
    tasks: Record<string, { inputs?: string[] }>;
  };
  for (const suite of ["test", "test:integration", "test:e2e:recordings"]) {
    expect(lmu.tasks[suite]?.inputs).toContain(preload);
  }
  expect(lmu.tasks["test:unit"]?.inputs).not.toContain(preload);
});
