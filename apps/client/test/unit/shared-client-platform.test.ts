import { expect, test } from "bun:test";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Glob } from "bun";

const root = resolve(import.meta.dir, "../../../..");
const sharedOnce = ["@raceiq/client-platform/stores/telemetry", "@raceiq/client-platform/stores/game", "@raceiq/client-platform/rpc/client"];

test("the app and every package load the same stores and request session", () => {
  const consumers = [...new Glob("{apps,packages}/*/package.json").scanSync(root)]
    .filter((path) => "@raceiq/client-platform" in (JSON.parse(readFileSync(join(root, path), "utf8")).dependencies ?? {}))
    .map((path) => join(root, dirname(path)));
  expect(consumers.length).toBeGreaterThan(1);
  for (const specifier of sharedOnce) {
    expect(new Set(consumers.map((consumer) => realpathSync(Bun.resolveSync(specifier, consumer)))).size).toBe(1);
  }
});
