import type { ExperimentVersion } from "../../../contracts";

const byVersionDesc = (a: ExperimentVersion, b: ExperimentVersion) => b.version - a.version;

/** Build parent/child forest while recovering orphaned cycles as roots. */
export function buildForest(tests: ExperimentVersion[]): { roots: ExperimentVersion[]; childrenOf: Map<number, ExperimentVersion[]> } {
  const byId = new Map(tests.map((t) => [t.id, t]));
  const childrenOf = new Map<number, ExperimentVersion[]>();
  const hasParent = new Set<number>();
  for (const t of tests) {
    const parent = t.parentVersionId != null ? byId.get(t.parentVersionId) : undefined;
    if (!parent) continue;
    hasParent.add(t.id);
    const arr = childrenOf.get(parent.id) ?? [];
    arr.push(t);
    childrenOf.set(parent.id, arr);
  }
  for (const arr of childrenOf.values()) arr.sort(byVersionDesc);
  const roots = tests.filter((t) => !hasParent.has(t.id)).sort(byVersionDesc);
  const reachable = new Set<number>();
  const stack = [...roots];
  while (stack.length) {
    const t = stack.pop()!;
    if (reachable.has(t.id)) continue;
    reachable.add(t.id);
    for (const child of childrenOf.get(t.id) ?? []) stack.push(child);
  }
  const orphanedCycle = tests.filter((t) => !reachable.has(t.id)).sort(byVersionDesc);
  return { roots: [...roots, ...orphanedCycle], childrenOf };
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
