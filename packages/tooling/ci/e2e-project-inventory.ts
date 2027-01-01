// Single source for Playwright project names, shared by the project definitions,
// the affected-verification planner and the browser verification runner.

export const independentProjects = [
  { project: "tunes", serverSet: "tunes" },
  { project: "race-strategy", serverSet: "isolated" },
  { project: "paint-shop", serverSet: "isolated" },
] as const;

/** Packages whose E2E specs live in `packages/<name>/test/e2e` and run as their own project. */
export const featureProjects = ["tracks-catalogue", "cars-catalogue", "lap-replay", "sessions-page", "session-analyse", "setups", "overlays", "game-lmu", "online"] as const;

/** Spec directories under `apps/e2e/tests/seeded` that run in each area project. */
export const seededAreaDirectories = {
  "seeded-live": ["live", "dash"],
  "seeded-experiments": ["chats"],
  "seeded-home": ["driver"],
} as const;

export const seededAreaProjects = Object.keys(seededAreaDirectories) as (keyof typeof seededAreaDirectories)[];

/** Projects that share the seeded server set, in planner order. */
const seededProjects = [
  ...seededAreaProjects,
  "seeded-routes",
  ...featureProjects,
] as const;

/** Journeys through the compiled app that run in their own CI job, before the other journeys. */
export const smokeProject = "smoke";

/** Every project that selects work, excluding setup projects and record-demo. */
export const selectableProjects = [
  ...independentProjects.map(({ project }) => project),
  ...seededProjects,
] as const;

/** Every project Playwright defines. */
export const knownProjects = [
  ...selectableProjects, smokeProject, "tunes-setup", "seeded-setup", "record-demo",
] as const;

/** Projects run by `test:e2e:seeded`: area projects and feature packages, not routes or `game-lmu`. */
export const seededKindProjects = [...seededAreaProjects, "cars-catalogue", "lap-replay", "sessions-page", "session-analyse", "setups", "overlays", "online"] as const;

/** The smallest server set that serves every named project in one Playwright process. */
export function serverSetFor(projects: readonly string[]): string {
  if (projects.every((project) => (seededProjects as readonly string[]).includes(project))) return "seeded";
  const independent = independentProjects.find(({ project }) => project === projects[0]);
  return independent && projects.every((project) => project === independent.project) ? independent.serverSet : "all";
}

/** Projects without a test in the output of `playwright test --list`. */
export function projectsWithoutTests(listing: string, projects: readonly string[]): string[] {
  const listed = new Set([...listing.matchAll(/^\s*\[([^\]]+)\] › /gm)].map(([, project]) => project));
  return projects.filter((project) => !listed.has(project));
}
