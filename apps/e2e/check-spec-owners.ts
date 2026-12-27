import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runtime } from "@raceiq/e2e-support/config/runtime";
import { selectableProjects, smokeProject } from "@raceiq/tooling/ci/e2e-project-inventory";
import { listTestFiles } from "@raceiq/tooling/test/list-test-files";
import { createProjects } from "./config/projects";
import { specOwnerErrors, type SpecException } from "./config/spec-owners";

const EXCEPTIONS: SpecException[] = [
  { path: "apps/e2e/tests/upgrade/", reason: "Runs from upgrade-smoke.config.ts against an installed older release" },
  { path: "apps/e2e/ui-screenshots/", reason: "Runs from responsive-screenshots.config.ts and marketing-screenshots.config.ts" },
  { path: "apps/e2e/voice-chat/", reason: "Runs locally from voice-chat.config.ts; needs speech models, Pocket TTS and the compiled binary" },
];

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
const specs = listTestFiles(root).filter((file) => /\.spec\.tsx?$/.test(file));
const errors = specOwnerErrors({
  root,
  specs,
  projects: createProjects(runtime),
  defaultTestDir: resolve(import.meta.dir, "tests"),
  selectable: [...selectableProjects, smokeProject],
  exceptions: EXCEPTIONS,
});
errors.push(...inputListErrors);
if (errors.length > 0) {
  console.error(`Browser spec coverage failed:\n${errors.map((error) => `- ${error}`).join("\n")}`);
  process.exit(1);
}
console.log(`All ${specs.length} browser specs belong to one Playwright project or a listed exception.`);
