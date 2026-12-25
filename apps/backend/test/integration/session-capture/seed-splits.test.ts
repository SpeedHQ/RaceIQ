import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const prepare = resolve(import.meta.dir, "../../../scripts/data/prepare-seed-splits.ts");
const fixture = resolve(import.meta.dir, "../../../../../packages/test-fixtures/artifacts/sessions/fm-2023-with-pitting/fixture.json");

test("seed lap splitting needs no SQLite client and rejects the wrong game", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-split-test-"));
  try {
    const preload = join(directory, "deny-sqlite.ts");
    await writeFile(preload, `import { mock } from "bun:test"; mock.module("@libsql/client/sqlite3", () => ({ createClient() { process.exit(72); } }));`);
    for (const game of ["acc", "fm-2023"]) {
      const child = Bun.spawn([process.execPath, "--preload", preload, prepare, fixture, game, directory], {
        env: { ...process.env, DATA_DIR: directory, DB_IN_MEMORY: "0" }, stdout: "pipe", stderr: "pipe",
      });
      const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      if (game === "acc") {
        expect(code).not.toBe(0);
        expect(err).toContain("Expected acc recording");
        expect(await readdir(directory)).not.toContain("fixture-result.json");
      } else {
        expect(code, err).toBe(0);
        expect(out).not.toContain("migration(s)");
        const result = await Bun.file(join(directory, "fixture-result.json")).json();
        expect(result.sessions[0].manifest.chunks.filter((chunk: { lapId?: string }) => chunk.lapId).length).toBe(3);
      }
    }
    expect(await readdir(directory)).not.toContain("app.db");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
