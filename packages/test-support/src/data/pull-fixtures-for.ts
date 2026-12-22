import { relative, resolve } from "node:path";
import { createFixtureNeeds } from "./fixture-needs";
import { prepareSessionTestFixtures } from "./materialize-recording-fixtures";
import { pullRemoteFixtures } from "./remote-fixtures";

const root = resolve(import.meta.dir, "../../../..");

/** Downloads the remote fixtures a script names. For entry points started without the test runner. */
export async function pullFixturesFor(entry: string): Promise<void> {
  const { needed } = createFixtureNeeds(root)([relative(root, entry).replaceAll("\\", "/")]);
  if (needed.size === 0) return;
  await pullRemoteFixtures([...needed], { root });
  await prepareSessionTestFixtures({ localOnly: true });
}

// The replay benchmark's own files are copied into older base revisions, so it cannot import this module.
if (import.meta.main) await pullFixturesFor(resolve(process.argv[2]!));
