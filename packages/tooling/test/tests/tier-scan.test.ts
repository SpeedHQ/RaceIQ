import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { COLUMNS, formatCsv, mergeLedger, parseCsv, readLedger, scanTiers, sourceSignals, type LedgerRow, type ScanResult } from "../tier-scan";

let root: string;

function write(path: string, content: string): void {
  const absolute = resolve(root, path);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, content);
}

beforeAll(() => {
  root = mkdtempSync(resolve(tmpdir(), "raceiq-tier-scan-"));
  write("package.json", JSON.stringify({ private: true, workspaces: ["packages/*", "apps/*"] }));
  write("packages/db/package.json", JSON.stringify({ name: "@raceiq/db", exports: { ".": "./index.ts", "./*": "./*.ts" } }));
  write("packages/db/index.ts", "export const db = 1;\nexport interface Row { id: number }\n");
  write("packages/db/lap-queries.ts", "import { db } from \"./index\";\nexport const laps = db;\n");
  write("packages/maths/package.json", JSON.stringify({ name: "@raceiq/maths", exports: { ".": "./index.ts" } }));
  write("packages/maths/index.ts", "export const one = 1;\n");
  write("apps/backend/package.json", JSON.stringify({ name: "@raceiq/backend" }));
  write("apps/backend/src/app.ts", "export const app = 1;\n");
  write("apps/backend/test/support/server.ts", "export const start = () => Bun.serve({ fetch: () => new Response() });\n");
  write("apps/backend/test/helper.test.ts", "import { start } from \"./support/server\";\nstart();\n");
  write("apps/backend/test/query.test.ts", "import { laps } from \"@raceiq/db/lap-queries\";\nimport { app } from \"../src/app\";\nconsole.log(laps, app);\n");
  write("apps/backend/test/type.test.ts", "import type { Row } from \"@raceiq/db\";\nimport { one } from \"@raceiq/maths\";\nexport const row: Row = { id: one };\n");
  write("apps/backend/test/page.spec.ts", "export {};\n");
  write("apps/backend/test/unit-files.txt", ["helper", "query", "type"].map((name) => `apps/backend/test/${name}.test.ts`).join("\n"));
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const scanned = (file: string, overrides: Partial<ScanResult> = {}): ScanResult =>
  ({ file, suite: "unit", tier: "unit", lane: "", owner: "@raceiq/db", signals: new Map(), ...overrides });

const ledgerRow = (file: string, overrides: Partial<LedgerRow> = {}): LedgerRow =>
  ({ ...Object.fromEntries(COLUMNS.map((column) => [column, ""])) as LedgerRow, file, ...overrides });

describe("tier scan", () => {
  test("follows test helpers and product modules, but not type-only imports", () => {
    const files = ["helper.test.ts", "page.spec.ts", "query.test.ts", "type.test.ts"].map((name) => `apps/backend/test/${name}`);
    const [helper, page, query, type] = scanTiers(root, files);
    expect(helper).toMatchObject({ suite: "unit", tier: "integration", lane: "core", owner: "@raceiq/backend" });
    expect([...helper!.signals.keys()]).toEqual(["server"]);
    expect(page).toMatchObject({ suite: "spec", tier: "integration", lane: "browser" });
    expect([...query!.signals.keys()]).toEqual(["database"]);
    expect(query!.owner).toBe("@raceiq/backend");
    expect(type).toMatchObject({ tier: "unit", lane: "", owner: "@raceiq/maths" });
  });

  test.each([
    ["mock.module(\"x\", () => ({}));", ["mock.module"]],
    ["await Bun.sleep(5);", ["real-timer"]],
    ["setTimeout(done, 20);", ["real-timer"]],
    ["setTimeout(done, 0);", []],
    ["vi.useFakeTimers(); setTimeout(done, 20);", []],
    ["import { writeFileSync } from \"node:fs\"; writeFileSync(path, \"\");", ["file-writing"]],
    ["import { readFileSync } from \"node:fs\"; readFileSync(path);", []],
    ["await fetch(url);", ["socket"]],
    ["globalThis.fetch = fake; await fetch(url);", []],
    ["await app.fetch(request);", []],
    ["const text = \"Bun.spawn()\";", []],
  ])("reads the signals of %s", (source, expected) => {
    expect([...sourceSignals(source, "ts")] as string[]).toEqual(expected);
  });
});

describe("tier ledger", () => {
  test("keeps written columns, refreshes the suite, adds new files and drops deleted ones", () => {
    const written = ledgerRow("b.test.ts", { current_suite: "unit", target_tier: "integration", lane: "core", target_owner: "@raceiq/shared", reason: "Writes a file", verdict: "split" });
    const merged = mergeLedger([ledgerRow("gone.test.ts"), written], [scanned("b.test.ts", { suite: "integration" }), scanned("a.test.ts")]);
    expect(merged).toEqual([
      ledgerRow("a.test.ts", { current_suite: "unit", target_tier: "unit", target_owner: "@raceiq/db" }),
      { ...written, current_suite: "integration" },
    ]);
  });

  test("survives commas, quotes and line breaks", () => {
    const row = ledgerRow("a.test.ts", { reason: "Says \"hi\", then\nstops" });
    expect(readLedger(formatCsv([[...COLUMNS], COLUMNS.map((column) => row[column])]))).toEqual([row]);
    expect(parseCsv("a,\r\nb,c\r\n")).toEqual([["a", ""], ["b", "c"]]);
  });

  test("rejects a file that is listed twice", () => {
    expect(() => mergeLedger([ledgerRow("a.test.ts"), ledgerRow("a.test.ts")], [])).toThrow("a.test.ts: more than one ledger row");
  });
});
