import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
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

/** Tasks that list their inputs by hand. ADR 0030: this list may only get shorter; new features declare dependencies instead. */
const IMPACT_TASKS = new Set([
  ...["cars", "experiments", "home", "live", "replay", "setups", "tracks"].map((area) => `e2e browser:area-${area}:impact`),
  ...["analyse", "compare", "experiments", "home", "live", "routes"].map((area) => `e2e browser:seeded-${area}:impact`),
  ...["fresh", "runtime", "seed", "smoke", "tunes", "tunes-unseeded", "ui-shared", "webgpu"].map((name) => `e2e browser:${name}:impact`),
  ...["verify:build", "verify:desktop", "visual:responsive", "visual:storybook"].map((name) => `e2e ${name}:impact`),
  "game-lmu e2e:impact",
]);

const root = resolve(import.meta.dir, "../..");
const impactTasks = [...new Bun.Glob("{apps,packages}/*/turbo.json").scanSync({ cwd: root })].flatMap((file) => {
  const { tasks = {} } = JSON.parse(readFileSync(resolve(root, file), "utf8")) as { tasks?: Record<string, unknown> };
  return Object.keys(tasks).filter((task) => task.endsWith(":impact")).map((task) => `${basename(dirname(file))} ${task}`);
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
for (const task of impactTasks) {
  if (!IMPACT_TASKS.delete(task)) errors.push(`${task}: new hand-written input list. Declare the dependency in package.json instead; see docs/adr/0030-test-tiers-and-ci-layout.md`);
}
for (const task of IMPACT_TASKS) errors.push(`${task}: no longer exists. Remove it from IMPACT_TASKS in apps/e2e/check-spec-owners.ts`);
if (errors.length > 0) {
  console.error(`Browser spec coverage failed:\n${errors.map((error) => `- ${error}`).join("\n")}`);
  process.exit(1);
}
console.log(`All ${specs.length} browser specs belong to one Playwright project or a listed exception.`);
