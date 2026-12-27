import { expect, test } from "bun:test";
import { countBrowserTests } from "@raceiq/tooling/test/count-browser-tests";
import { journeyErrors } from "../../config/journeys";

const check = (specs: Record<string, number>) => journeyErrors(new Map(Object.entries(specs)), { "a.spec.ts": "Watch a lap" }, { "old.spec.ts": 3 });

test("accepts one test per journey and unchanged older specs", () => {
  expect(check({ "a.spec.ts": 1, "old.spec.ts": 3 })).toEqual([]);
});

test("rejects a browser test outside the listed journeys", () => {
  expect(check({ "a.spec.ts": 1, "old.spec.ts": 3, "new.spec.ts": 1 })).toEqual([expect.stringContaining("new.spec.ts: not a listed journey")]);
  expect(check({ "a.spec.ts": 2, "old.spec.ts": 3 })).toEqual([expect.stringContaining("a.spec.ts: holds 2 tests")]);
  expect(check({ "a.spec.ts": 1, "old.spec.ts": 4 })).toEqual([expect.stringContaining("old.spec.ts: holds 4 tests, more than")]);
});

test("keeps the list of older specs shrinking", () => {
  expect(check({ "a.spec.ts": 1, "old.spec.ts": 2 })).toEqual([expect.stringContaining("lower its number")]);
  expect(check({ "a.spec.ts": 1 })).toEqual([expect.stringContaining("old.spec.ts: listed")]);
});

test("counts a test whatever its title or body expression is", () => {
  for (const call of [
    'test("a", f);', "test(`${game} a`, f);", "test(title, f);", 'test(names["a"], async () => {});', 'test("a", { tag: "@slow" }, f);',
    'test("a", withServer(async () => {}));', 'test.only("a", f);', "test.skip(title, f);", 'test.fixme("a", f);', 'test.fail("a", async () => {});',
    'for (const width of [1, 2]) test(`${width}`, f);', 'test(\n  "a",\n  f,\n);',
  ]) expect(countBrowserTests(call), call).toBe(1);
});

test("does not count annotations, groups, hooks, steps or text", () => {
  for (const call of [
    'test.skip(!enabled, "needs a model");', "test.skip(true, `none for ${game}`);", 'test.skip(({ browserName }) => browserName === "x", "reason");',
    'test.fixme(slow, "a" + reason);', "test.fail();", 'test.describe("a", f);', 'test.describe.only("a", f);', "test.beforeEach(f);", 'test.step("a", f);',
    "test.setTimeout(1);", "test.slow(condition, reason);", "test.use({});", "test.info();", "/a/.test(value);", '// test("a", f);', "const text = `test(\"a\", f);`;",
  ]) expect(countBrowserTests(call), call).toBe(0);
});
