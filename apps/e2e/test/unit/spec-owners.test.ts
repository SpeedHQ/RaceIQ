import { describe, expect, test } from "bun:test";
import { specOwnerErrors } from "../../config/spec-owners";

const check = (overrides: Partial<Parameters<typeof specOwnerErrors>[0]>) => specOwnerErrors({
  root: "/repo",
  specs: [],
  projects: [],
  defaultTestDir: "/repo/apps/e2e/tests",
  selectable: ["dash", "tunes", "tunes-unseeded", "replay", "replay-gpu"],
  exceptions: [],
  ...overrides,
});

describe("browser spec ownership", () => {
  test("names a spec that no project runs", () => {
    const errors = check({
      projects: [{ name: "dash", testMatch: "seeded/dash/**/*.spec.ts" }],
      specs: ["apps/e2e/tests/seeded/dash/a.spec.ts", "apps/e2e/tests/seeded/new-area/b.spec.ts", "packages/new-page/test/e2e/c.spec.ts"],
    });
    expect(errors).toHaveLength(2);
    expect(errors[0]).toStartWith("apps/e2e/tests/seeded/new-area/b.spec.ts: no Playwright project runs it");
    expect(errors[1]).toStartWith("packages/new-page/test/e2e/c.spec.ts: no Playwright project runs it");
  });

  test("rejects two projects running one spec unless they split it by title", () => {
    const specs = ["apps/e2e/tests/tunes/acc.spec.ts"];
    const title = /empty state/;
    const tunes = { name: "tunes", testMatch: "tunes/**/*.spec.ts" };
    const unseeded = { name: "tunes-unseeded", testMatch: ["tunes/acc.spec.ts"], grep: title };
    expect(check({ specs, projects: [{ ...tunes, grepInvert: title }, unseeded] })).toEqual([]);
    expect(check({ specs, projects: [tunes, unseeded] })[0]).toContain("runs in both tunes and tunes-unseeded");
  });

  test("counts a spec one project ignores for another as owned once", () => {
    const gpu = ["compare/camera.spec.ts"];
    const testDir = "/repo/packages/lap-replay/test/e2e";
    const specs = ["packages/lap-replay/test/e2e/compare/camera.spec.ts", "packages/lap-replay/test/e2e/analyse/chart.spec.ts"];
    const other = { name: "replay-gpu", testDir, testMatch: gpu };
    expect(check({ specs, projects: [{ name: "replay", testDir, testIgnore: gpu }, other] })).toEqual([]);
    expect(check({ specs, projects: [{ name: "replay", testDir }, other] })).toHaveLength(1);
  });

  test("allows a listed exception and rejects one that no longer applies", () => {
    const exceptions = [{ path: "apps/e2e/tests/upgrade/", reason: "own config" }];
    expect(check({ exceptions, specs: ["apps/e2e/tests/upgrade/smoke.spec.ts"] })).toEqual([]);
    expect(check({ exceptions })[0]).toContain("exception matches no unowned spec");
  });
});
