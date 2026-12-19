import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { link, mkdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { rawFixtureFileName, readRecordingFixtureIndex, restoreRawRecordingFixture } from "./recording-fixture";
import { FIXTURES } from "./fixture-paths";

const root = resolve(import.meta.dir, "../../../..");

export async function materializeRawFixture(relativeIndex: string): Promise<string> {
  const indexPath = resolve(root, relativeIndex);
  const index = await readRecordingFixtureIndex(indexPath);
  const name = basename(dirname(indexPath));
  const destination = join(root, "packages/test-fixtures/artifacts/.raw", index.rawSha256, rawFixtureFileName(name, index));
  if (existsSync(destination)) return destination;
  await mkdir(dirname(destination), { recursive: true });
  const temporary = `${destination}.${randomUUID()}`;
  try {
    await restoreRawRecordingFixture(indexPath, temporary);
    await rename(temporary, destination);
  } catch (error) {
    // A parallel owner may have materialized the same content-addressed file first.
    if (!existsSync(destination)) throw error;
  } finally {
    await rm(temporary, { force: true });
  }
  return destination;
}

export async function publishSessionTestFixture(cached: string, sessionDir: string): Promise<void> {
  const target = join(sessionDir, basename(cached));
  if ((await stat(target).catch(() => null))?.ino === (await stat(cached)).ino) return;
  await mkdir(sessionDir, { recursive: true });
  const temporary = `${target}.${randomUUID()}`;
  await link(cached, temporary);
  try {
    await rename(temporary, target);
  } catch (error) {
    // Parallel owners preload the same fixtures; losing the race to an identical link is fine.
    if ((await stat(target).catch(() => null))?.ino !== (await stat(cached)).ino) throw error;
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function prepareSessionTestFixtures(): Promise<void> {
  const sessionDir = join(root, "packages/test-fixtures/artifacts/sessions");
  for (const [game, indexes] of Object.entries(FIXTURES)) {
    if (game === "lmu") continue;
    for (const index of indexes) {
      if (basename(index) !== "fixture.json") continue;
      await publishSessionTestFixture(await materializeRawFixture(index), sessionDir);
    }
  }
}

if (import.meta.main) await prepareSessionTestFixtures();
