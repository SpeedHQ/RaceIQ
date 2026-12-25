import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { discoverTestOwners, readSuiteFiles } from "./owners";

export interface IntegrationTimings {
  /** Files whose replay needs several GB; they are spread so that no leg holds two while legs outnumber them. */
  wholeRecordingReplays: string[];
  seconds: Record<string, number>;
}

interface Leg {
  files: string[];
  seconds: number;
  replays: number;
}

interface LegAssignment {
  legs: string[][];
  /** Files without a recorded time, which count as the median. */
  untimed: string[];
}

function median(values: number[]): number {
  if (values.length === 0) return 1;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function lightest(legs: Leg[], replay: boolean): Leg {
  return legs.reduce((best, leg) => {
    const order = (replay ? leg.replays - best.replays : 0) || leg.seconds - best.seconds;
    return order < 0 ? leg : best;
  });
}

/** Longest first into the lightest leg. The result depends only on the set of files and the timings. */
export function assignLegs(files: string[], timings: IntegrationTimings, count: number): LegAssignment {
  const untimed = files.filter((file) => timings.seconds[file] === undefined).sort();
  const fallback = median(files.flatMap((file) => timings.seconds[file] ?? []));
  const replays = new Set(timings.wholeRecordingReplays);
  const queue = files
    .map((file) => ({ file, seconds: timings.seconds[file] ?? fallback, replay: replays.has(file) }))
    .sort((a, b) => Number(b.replay) - Number(a.replay) || b.seconds - a.seconds || (a.file < b.file ? -1 : 1));
  const legs: Leg[] = Array.from({ length: count }, () => ({ files: [], seconds: 0, replays: 0 }));
  for (const { file, seconds, replay } of queue) {
    const leg = lightest(legs, replay);
    leg.files.push(file);
    leg.seconds += seconds;
    leg.replays += Number(replay);
  }
  return { legs: legs.map((leg) => leg.files), untimed };
}

function integrationFiles(root: string): string[] {
  return discoverTestOwners(root).flatMap((owner) => readSuiteFiles(root, owner, "integration"));
}

/** The split depends on which files exist in every package, so a saved result of a leg is valid only for this list. */
export function integrationFilesDigest(root: string): string {
  return new Bun.CryptoHasher("sha256").update(integrationFiles(root).sort().join("\n")).digest("hex");
}

/** The integration files of leg `2/3` across all packages, so that every job computes the same split. */
export function integrationLeg(root: string, leg: string): { files: Set<string>; untimed: Set<string> } {
  const [, index, count] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(leg) ?? [];
  if (!index || Number(index) > Number(count)) throw new Error(`RACEIQ_TEST_LEG must look like 2/3, got ${leg}`);
  const files = integrationFiles(root);
  const timings = JSON.parse(readFileSync(resolve(root, "packages/tooling/test/integration-timings.json"), "utf8")) as IntegrationTimings;
  const { legs, untimed } = assignLegs(files, timings, Number(count));
  return { files: new Set(legs[Number(index) - 1]), untimed: new Set(untimed) };
}
