// Single source for Playwright project names, shared by the project definitions,
// the affected-verification planner and the browser verification runner.

export const independentProjects = [
  { project: "fresh-install", serverSet: "fresh" },
  { project: "tunes", serverSet: "tunes" },
  { project: "tunes-unseeded", serverSet: "tunes-unseeded" },
  { project: "race-strategy", serverSet: "isolated" },
] as const;

/** Packages whose E2E specs live in `packages/<name>/test/e2e` and run as their own project. */
export const featureProjects = ["tracks-catalogue", "cars-catalogue", "lap-replay", "sessions-page", "session-analyse", "settings", "setups", "overlays", "game-lmu", "online"] as const;

/** Spec directories under `apps/e2e/tests/seeded` that run in each area project. */
export const seededAreaDirectories = {
  "seeded-analyse": ["analyse"],
  "seeded-compare": ["compare"],
  "seeded-live": ["live", "raw", "dash", "dev-tools"],
  "seeded-experiments": ["chats"],
  "seeded-home": ["landing", "driver"],
} as const;

export type SeededAreaProject = keyof typeof seededAreaDirectories;
export const seededAreaProjects = Object.keys(seededAreaDirectories) as SeededAreaProject[];

/**
 * Seeded specs that change shared data, so they run after the rest of their area. Each runs in a
 * Playwright teardown project, which selecting the area project includes.
 */
export const lastSpecs: Partial<Record<SeededAreaProject, string>> = {
  "seeded-analyse": "seeded/analyse/core-flow.spec.ts",
  "seeded-live": "seeded/dev-tools/server-import.spec.ts",
};

const lastSuffix = "-last";
export const lastProject = (area: SeededAreaProject) => `${area}${lastSuffix}`;
/** The selectable project a Playwright project's results count for. */
export const owningProject = (project: string) => project.endsWith(lastSuffix) ? project.slice(0, -lastSuffix.length) : project;

/** `lap-replay` specs that need the native GPU project. */
export const nativeGpuSpecs = ["compare/spectate-native-camera.spec.ts", "compare/spectate-transition.spec.ts"];

export const webgpuProject = "lap-replay-webgpu";

/** Projects that share the seeded server set, in planner order. */
export const seededProjects = [
  ...seededAreaProjects,
  "seeded-routes",
  ...featureProjects,
] as const;

/** Journeys through the compiled app that run in their own CI job, before the feature projects. */
export const smokeProject = "smoke";

/** Every project that selects work, excluding setup projects and record-demo. */
export const selectableProjects = [
  ...independentProjects.map(({ project }) => project),
  ...seededProjects,
  webgpuProject,
] as const;

/** Every project Playwright defines. */
export const knownProjects = [
  ...selectableProjects, smokeProject, ...(Object.keys(lastSpecs) as SeededAreaProject[]).map(lastProject), "tunes-setup", "seeded-setup", "record-demo",
] as const;

/** Projects run by `test:e2e:seeded`: area projects and feature packages, not routes or `game-lmu`. */
export const seededKindProjects = [...seededAreaProjects, webgpuProject, "cars-catalogue", "lap-replay", "sessions-page", "session-analyse", "settings", "setups", "overlays", "online"] as const;
