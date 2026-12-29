export const rounds = [
  { revision: "base-1", checkout: "base", caseOrder: "forward" },
  { revision: "current-1", checkout: "current", caseOrder: "forward" },
  { revision: "current-2", checkout: "current", caseOrder: "reverse" },
  { revision: "base-2", checkout: "base", caseOrder: "reverse" },
  { revision: "current-3", checkout: "current", caseOrder: "reverse" },
  { revision: "base-3", checkout: "base", caseOrder: "reverse" },
  { revision: "base-4", checkout: "base", caseOrder: "forward" },
  { revision: "current-4", checkout: "current", caseOrder: "forward" },
] as const;
export type Round = typeof rounds[number];
export const pipelineRounds: readonly Round[] = rounds.slice(0, 4);

/** Orders reports as base-1, current-1, base-2, current-2, whichever side ran first. */
export function pairedReports(suiteRounds: readonly Round[], reportOf: (round: Round) => string): string[] {
  const reportsFor = (checkout: Round["checkout"]): string[] =>
    suiteRounds.filter((round) => round.checkout === checkout).toSorted((a, b) => a.revision.localeCompare(b.revision)).map(reportOf);
  const currentReports = reportsFor("current");
  return reportsFor("base").flatMap((basePath, index) => [basePath, currentReports[index]!]);
}
