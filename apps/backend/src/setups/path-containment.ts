import { sep } from "node:path";

/** Whether a resolved path is inside a resolved setup root. */
export function isPathWithinSetupsFolder(
  candidatePath: string,
  basePath: string,
  allowBase = false,
): boolean {
  return candidatePath.startsWith(basePath + sep)
    || (allowBase && candidatePath === basePath);
}
