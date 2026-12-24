import { resolve } from "node:path";

const fixturesRoot = resolve(import.meta.dirname, "../fixtures");

export function fixturePath(...segments: string[]): string {
  return resolve(fixturesRoot, ...segments);
}
