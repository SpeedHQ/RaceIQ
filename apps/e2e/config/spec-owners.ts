import type { PlaywrightTestConfig } from "@playwright/test";

type Project = NonNullable<PlaywrightTestConfig["projects"]>[number];

export interface SpecException {
  path: string;
  reason: string;
}

const DEFAULT_TEST_MATCH = "**/*.{spec,test}.{ts,tsx}";

function matches(patterns: Project["testMatch"], path: string): boolean {
  return [patterns ?? []].flat().some((pattern) => {
    if (typeof pattern !== "string") return pattern.test(path);
    return new Bun.Glob(pattern.startsWith("**/") ? pattern : `**/${pattern}`).match(path);
  });
}

function owns(project: Project, path: string, defaultTestDir: string): boolean {
  const testDir = (project.testDir ?? defaultTestDir).replaceAll("\\", "/");
  return path.startsWith(`${testDir}/`)
    && matches(project.testMatch ?? DEFAULT_TEST_MATCH, path)
    && !matches(project.testIgnore, path);
}

/** Two projects may share a file when one runs exactly the titles the other leaves out. */
function splitByTitle(a: Project, b: Project): boolean {
  return (a.grep !== undefined && String(a.grep) === String(b.grepInvert))
    || (b.grep !== undefined && String(b.grep) === String(a.grepInvert));
}

export function specOwnerErrors(options: {
  root: string;
  specs: string[];
  projects: Project[];
  defaultTestDir: string;
  selectable: readonly string[];
  exceptions: SpecException[];
}): string[] {
  const root = options.root.replaceAll("\\", "/");
  const defaultTestDir = options.defaultTestDir.replaceAll("\\", "/");
  const errors: string[] = [];
  const used = new Set<SpecException>();
  for (const spec of options.specs) {
    const owners = options.projects.filter((project) => owns(project, `${root}/${spec}`, defaultTestDir));
    if (owners.length === 0) {
      const exception = options.exceptions.find(({ path }) => spec.startsWith(path));
      if (exception) used.add(exception);
      else errors.push(`${spec}: no Playwright project runs it; add it to a project in apps/e2e/config/projects.ts`);
      continue;
    }
    const selected = owners.filter((project) => options.selectable.includes(project.name!));
    const overlap = selected.flatMap((a, index) => selected.slice(index + 1).filter((b) => !splitByTitle(a, b)).map((b) => `${a.name} and ${b.name}`));
    if (overlap.length > 0) errors.push(`${spec}: runs in both ${overlap.join(", ")}; make one project ignore it`);
  }
  for (const exception of options.exceptions) {
    if (!used.has(exception)) errors.push(`${exception.path}: exception matches no unowned spec; remove it from apps/e2e/check-spec-owners.ts`);
  }
  return errors;
}
