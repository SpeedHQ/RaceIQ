import type { ExperimentVersion } from "../../../contracts";

const byVersionDesc = (a: ExperimentVersion, b: ExperimentVersion) => b.version - a.version;

type ChildVersions = Map<number, ExperimentVersion[]>;

/** Versions by the id of the one they were built from, newest first. A version whose parent is gone has none. */
function groupByParent(tests: readonly ExperimentVersion[]): { childrenOf: ChildVersions; parentless: ExperimentVersion[] } {
  const known = new Set(tests.map((test) => test.id));
  const childrenOf: ChildVersions = new Map();
  const parentless: ExperimentVersion[] = [];
  for (const test of [...tests].sort(byVersionDesc)) {
    const parentId = test.parentVersionId;
    if (parentId == null || !known.has(parentId)) {
      parentless.push(test);
      continue;
    }
    const siblings = childrenOf.get(parentId);
    if (siblings) siblings.push(test);
    else childrenOf.set(parentId, [test]);
  }
  return { childrenOf, parentless };
}

function reachableIds(roots: readonly ExperimentVersion[], childrenOf: ChildVersions): Set<number> {
  const reachable = new Set<number>();
  const stack = [...roots];
  while (stack.length) {
    const test = stack.pop()!;
    if (reachable.has(test.id)) continue;
    reachable.add(test.id);
    stack.push(...(childrenOf.get(test.id) ?? []));
  }
  return reachable;
}

/** Build parent/child forest while recovering orphaned cycles as roots. */
function buildForest(tests: ExperimentVersion[]): { roots: ExperimentVersion[]; childrenOf: ChildVersions } {
  const { childrenOf, parentless } = groupByParent(tests);
  const reachable = reachableIds(parentless, childrenOf);
  const orphanedCycle = tests.filter((test) => !reachable.has(test.id)).sort(byVersionDesc);
  return { roots: [...parentless, ...orphanedCycle], childrenOf };
}

export interface VersionRow {
  version: ExperimentVersion;
  /** How many branches the version is away from the main line. */
  level: number;
  /** Starts a branch, continues the line above it, or stands on its own. */
  link: "root" | "branch" | "line";
  hasNext: boolean;
}

/** Versions from the one it was built from up to the root, nearest first. */
export function versionParents(tests: readonly ExperimentVersion[], version: ExperimentVersion): ExperimentVersion[] {
  const byId = new Map(tests.map((test) => [test.id, test]));
  const parents: ExperimentVersion[] = [];
  let next = version.parentVersionId;
  while (next != null) {
    const parent = byId.get(next);
    if (!parent || parent === version || parents.includes(parent)) break;
    parents.push(parent);
    next = parent.parentVersionId;
  }
  return parents;
}

/** Rows of the version list. The line that leads to the active version, or else to the newest one, stays on its level; the others branch off above it. */
export function versionRows(tests: ExperimentVersion[], headVersionId: number | null): VersionRow[] {
  const { roots, childrenOf } = buildForest(tests);
  const head = tests.find((test) => test.id === headVersionId);
  const active = new Set(head ? [head.id, ...versionParents(tests, head).map((test) => test.id)] : []);
  const rows: VersionRow[] = [];
  const seen = new Set<number>();
  const add = (version: ExperimentVersion, level: number, link: VersionRow["link"]) => {
    if (seen.has(version.id)) return;
    seen.add(version.id);
    const children = (childrenOf.get(version.id) ?? []).filter((child) => !seen.has(child.id));
    const main = children.find((child) => active.has(child.id)) ?? children[0];
    rows.push({ version, level, link, hasNext: main != null });
    for (const child of children) if (child !== main) add(child, level + 1, "branch");
    if (main) add(main, level, "line");
  };
  for (const root of [...roots].reverse()) add(root, 0, "root");
  return rows;
}
