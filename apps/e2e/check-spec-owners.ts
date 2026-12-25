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

const root = resolve(import.meta.dir, "../..");
const specs = listTestFiles(root).filter((file) => /\.spec\.tsx?$/.test(file));
const errors = specOwnerErrors({
  root,
  specs,
  projects: createProjects(runtime),
  defaultTestDir: resolve(import.meta.dir, "tests"),
  selectable: [...selectableProjects, smokeProject],
  exceptions: EXCEPTIONS,
});
if (errors.length > 0) {
  console.error(`Browser spec coverage failed:\n${errors.map((error) => `- ${error}`).join("\n")}`);
  process.exit(1);
}
console.log(`All ${specs.length} browser specs belong to one Playwright project or a listed exception.`);
