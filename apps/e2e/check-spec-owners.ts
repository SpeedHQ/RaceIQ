import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runtime } from "@raceiq/e2e-support/config/runtime";
import { selectableProjects, smokeProject } from "@raceiq/tooling/ci/e2e-project-inventory";
import { countBrowserTests } from "@raceiq/tooling/test/count-browser-tests";
import { listTestFiles } from "@raceiq/tooling/test/list-test-files";
import { journeyErrors } from "./config/journeys";
import { createProjects } from "./config/projects";
import { specOwnerErrors, type SpecException } from "./config/spec-owners";

const EXCEPTIONS: SpecException[] = [
  { path: "apps/e2e/tests/upgrade/", reason: "Runs from upgrade-smoke.config.ts against an installed older release" },
  { path: "apps/e2e/ui-screenshots/", reason: "Runs from responsive-screenshots.config.ts and marketing-screenshots.config.ts" },
  { path: "apps/e2e/voice-chat/", reason: "One journey, run by hand from voice-chat.config.ts; needs speech models, Pocket TTS and the compiled binary" },
];

/** Not in the journey list: the compiled smoke journeys, the server startup checks, the demo recorder and an opt-in benchmark. */
const OUTSIDE_JOURNEYS = ["apps/e2e/tests/smoke/", "apps/e2e/tests/setup/", "apps/e2e/tests/recording/", "packages/game-lmu/test/e2e/browser/compare/lmu-opponent-cold-load.spec.ts", ...EXCEPTIONS.map(({ path }) => path)];

/** Decide whether a whole CI job runs, not which specs. ADR 0030: browser specs are selected by package dependencies only. */
const JOB_IMPACT_TASKS = ["visual:responsive:impact", "visual:storybook:impact", "verify:build:impact", "verify:desktop:impact"];

const root = resolve(import.meta.dir, "../..");
const inputListErrors = [...new Bun.Glob("{apps,packages}/*/turbo.json").scanSync({ cwd: root })].flatMap((file) => {
  const { tasks = {} } = JSON.parse(readFileSync(resolve(root, file), "utf8")) as { tasks?: Record<string, { inputs?: string[] }> };
  return Object.entries(tasks).filter(([task, { inputs = [] }]) =>
    task.endsWith(":impact") ? !(file.replaceAll("\\", "/") === "apps/e2e/turbo.json" && JOB_IMPACT_TASKS.includes(task))
      : (task === "test:e2e" || task.startsWith("browser:")) && inputs.some((input) => /^\$TURBO_ROOT\$\/(apps|packages)\/(?!tooling|test-fixtures\/)/.test(input)),
  ).map(([task]) => `${file} ${task}: lists files of other workspaces. Depend on their tasks instead; see docs/adr/0030-test-tiers-and-ci-layout.md`);
});
// Git still lists a deleted file until the deletion is staged.
const specs = listTestFiles(root).filter((file) => /\.spec\.tsx?$/.test(file) && existsSync(resolve(root, file)));
const errors = specOwnerErrors({
  root,
  specs,
  projects: createProjects(runtime),
  defaultTestDir: resolve(import.meta.dir, "tests"),
  selectable: [...selectableProjects, smokeProject],
  exceptions: EXCEPTIONS,
});
errors.push(...inputListErrors);
errors.push(...journeyErrors(new Map(specs
  .filter((spec) => !OUTSIDE_JOURNEYS.some((path) => spec.startsWith(path)))
  .map((spec) => [spec, countBrowserTests(readFileSync(resolve(root, spec), "utf8"))]))));
if (errors.length > 0) {
  console.error(`Browser spec coverage failed:\n${errors.map((error) => `- ${error}`).join("\n")}`);
  process.exit(1);
}
console.log(`All ${specs.length} browser specs belong to one Playwright project or a listed exception.`);
