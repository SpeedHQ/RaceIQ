// Single source for Playwright project names, shared by the project definitions,
// the affected-verification planner and the browser verification runner.

export const independentProjects = [
  { project: "fresh-install", serverSet: "fresh" },
  { project: "tunes", serverSet: "tunes" },
  { project: "tunes-unseeded", serverSet: "tunes-unseeded" },
  { project: "race-strategy", serverSet: "isolated" },
] as const;

/** Packages whose E2E specs live in `packages/<name>/test/e2e` and run as their own project. */
export const featureProjects = ["tracks-catalogue", "cars-catalogue", "lap-replay", "sessions-page", "session-analyse", "settings", "setups", "overlays", "online"] as const;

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

/** Seeded specs that mutate shared state and run in `seeded-imports` instead of their area project. */
export const sequentialImportSpecs = [
  "seeded/analyse/core-flow.spec.ts",
  "seeded/dev-tools/server-import.spec.ts",
  "seeded/settings/storage.spec.ts",
];

export const webgpuProject = "lap-replay-webgpu";

/** Projects that share the seeded server set, in planner order. */
export const seededProjects = [
  ...seededAreaProjects,
  "seeded-routes",
  "seeded-imports",
  ...featureProjects,
] as const;

/** Every project that selects work, excluding setup projects and record-demo. */
export const selectableProjects = [
  ...independentProjects.map(({ project }) => project),
  ...seededProjects,
  webgpuProject,
] as const;

/** Every project Playwright defines. */
export const knownProjects = [...selectableProjects, "tunes-setup", "seeded-setup", "record-demo"] as const;

/** Projects run by `test:e2e:seeded`: area projects and feature packages, not routes/imports. */
export const seededKindProjects = [...seededAreaProjects, webgpuProject, "cars-catalogue", "lap-replay", "sessions-page", "session-analyse", "settings", "setups", "overlays", "online"] as const;
