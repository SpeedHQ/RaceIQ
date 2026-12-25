import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

function checkPaths(assertions: string) {
  // Playwright support is a separate workspace; check its contract through Bun.
  const libsql = pathToFileURL(Bun.resolveSync("libsql", resolve(import.meta.dir, "../../../../../packages/e2e-support"))).href;
  const source = `
    import assert from "node:assert/strict";
    import { FIXTURES, LMU_OPPONENT_COLD_LOAD_FIXTURE_PARTS } from "./packages/test-support/src/data/fixture-paths";
    import { DEFAULT_GAMES } from "./packages/test-support/src/data/seed-db-options";
    import { portableCapturePath } from "./packages/e2e-support/src/server/seeded-database";
    const libsqlUrl = ${JSON.stringify(libsql)};
    ${assertions}
  `;
  const result = Bun.spawnSync([process.execPath, "--eval", source], {
    cwd: resolve(import.meta.dir, "../../../../.."), env: process.env, stdout: "pipe", stderr: "pipe",
  });
  expect(result.exitCode, result.stdout.toString() + result.stderr.toString()).toBe(0);
}

test("demo seed defaults retain the full LMU multiplayer recording", () => {
  checkPaths(`
    assert.deepEqual(FIXTURES.lmu, ["packages/test-fixtures/artifacts/sessions/lmu-2026-10-22T21-59-41-929Z/fixture.json"]);
    assert.notDeepEqual(FIXTURES.lmu, LMU_OPPONENT_COLD_LOAD_FIXTURE_PARTS);
  `);
});

test("portable seed paths accept every default game and normalize Windows separators", () => {
  checkPaths(`
    for (const game of DEFAULT_GAMES) {
      const own = "sessions/" + game + "/own/capture.bin";
      assert.equal(portableCapturePath(own.replaceAll("/", String.fromCharCode(92))), own);
      const others = "sessions/" + game + "/others/capture.bin.gz";
      assert.equal(portableCapturePath(others), others);
    }
  `);
});

test("portable seed paths accept LMU capture manifests", () => {
  checkPaths(`
    const manifest = "sessions/lmu/own/bundle-1/capture-manifest.json";
    assert.equal(portableCapturePath(manifest), manifest);
  `);
});


test("portable seed paths accept bundle manifests for every default game", () => {
  checkPaths(`
    for (const game of DEFAULT_GAMES) {
      const path = "sessions/" + game + "/own/session-1/abc-1/manifest.json";
      assert.equal(portableCapturePath(path), path);
    }
  `);
});

test("portable seed paths reject absolute paths, traversal, unknown games and unexpected files", () => {
  checkPaths(`
    for (const path of ["C:/sessions/ams2/own/capture.bin", "../sessions/ams2/capture.bin", "sessions/ams2/../capture.bin", "sessions/pmr/capture.bin", "sessions/ams2/capture.txt", "sessions/lmu/own/../capture-manifest.json", "sessions/lmu/own/bundle/capture-manifest.json/../../capture.bin"]) {
      assert.throws(() => portableCapturePath(path), /Invalid seeded capture path/);
    }
  `);
});

test("normalized LMU bundle paths survive seed artifact restoration", () => {
  checkPaths(`
    const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join, dirname } = await import("node:path");
    const { default: Database } = await import(libsqlUrl);
    const { normalizeSeededCapturePaths, restoreSeededDatabase } = await import("./packages/e2e-support/src/server/seeded-database");
    const root = mkdtempSync(join(tmpdir(), "raceiq-seed-roundtrip-"));
    try {
      const source = join(root, "source");
      const target = join(root, "target");
      mkdirSync(source);
      mkdirSync(target);
      const database = new Database(join(source, "app.db"));
      database.exec("CREATE TABLE sessions (id INTEGER PRIMARY KEY, game_id TEXT, raw_file TEXT, capture_manifest_file TEXT, capture_archive_file TEXT); CREATE TABLE laps (session_id INTEGER, raw_frame_count INTEGER);");
      let manifestPath;
      for (const [index, game] of DEFAULT_GAMES.entries()) {
        const path = join(source, "sessions", game, "own", game === "lmu" ? "bundle/capture-manifest.json" : "capture.bin");
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, game === "lmu" ? JSON.stringify({ version: 5, archiveFile: "capture.bin.gz", gameId: "lmu" }) : "capture"); if (game === "lmu") writeFileSync(join(dirname(path), "capture.bin.gz"), "capture");
        const manifest = game === "lmu" ? path : null;
        if (manifest) manifestPath = path;
        database.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, NULL)").run(index + 1, game, path, manifest);
        database.prepare("INSERT INTO laps VALUES (?, 1)").run(index + 1);
      }
      normalizeSeededCapturePaths(database, source);
      database.close();
      writeFileSync(join(source, "chat-memory.db"), "chat fixture");
      restoreSeededDatabase(root, target, join(source, "app.db"));
      const restored = new Database(join(target, "app.db"));
      try {
        const row = restored.prepare("SELECT raw_file, capture_manifest_file FROM sessions WHERE game_id = 'lmu'").get();
        const expected = join(target, "sessions/lmu/own/bundle/capture-manifest.json");
        assert.equal(row.raw_file, expected);
        assert.equal(row.capture_manifest_file, expected);
        assert.equal(readFileSync(expected, "utf8"), readFileSync(manifestPath, "utf8"));
      } finally { restored.close(); }
    } finally { try { rmSync(root, { recursive: true, force: true }); } catch {} }
  `);
});
