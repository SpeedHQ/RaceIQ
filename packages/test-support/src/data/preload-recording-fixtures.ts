import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { plugin } from "bun";
import { createFixtureNeeds } from "./fixture-needs";
import { isCurrentRemoteFixture, pullGameFiles, remoteFixturePaths } from "./remote-fixtures";
import { prepareSessionTestFixtures } from "./materialize-recording-fixtures";

const root = resolve(import.meta.dir, "../../../..");

await prepareSessionTestFixtures({ localOnly: true });

try {
  await pullGameFiles([], { root, attempts: 1 });
} catch (error) {
  console.warn(`Tests that read track maps or car images may fail, because those files are missing or outdated (${error instanceof Error ? error.message : String(error)}). Run: bun run assets:pull`);
}

// Bun names only the first test file to a preload, so each one is checked as it loads.
const isMissing = (path: string) => !isCurrentRemoteFixture(root, path);
if (remoteFixturePaths(root).some(isMissing)) {
  const fixtureNeeds = createFixtureNeeds(root);
  plugin({
    name: "raceiq-remote-fixtures",
    setup(build) {
      build.onLoad({ filter: /\.(test|spec)\.tsx?$/ }, ({ path }) => {
        const file = relative(root, path).replaceAll("\\", "/");
        const missing = [...fixtureNeeds([file]).external].filter(isMissing);
        if (missing.length > 0) {
          throw new Error(`${file} needs fixtures that are missing or outdated. Run: bun run fixtures:pull ${missing.map((item) => `"${item}"`).join(" ")}`);
        }
        return { contents: readFileSync(path, "utf8"), loader: path.endsWith("x") ? "tsx" : "ts" };
      });
    },
  });
}
