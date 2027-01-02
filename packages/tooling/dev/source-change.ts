import { statSync } from "node:fs";

/** Windows also reports a change when a file is only read, because that updates its last access time. */
export function isSourceChange(event: string, path: string, since: number): boolean {
  if (event !== "change") return true;
  const modified = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
  return modified === undefined || modified > since;
}
