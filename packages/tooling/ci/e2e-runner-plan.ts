/** Recorded seconds per feature and spec file. */
export type SpecSeconds = Record<string, Record<string, number>>;

export interface SpecTimings {
  source: string;
  targetSecondsPerRunner: number;
  featureOverheadSeconds: number;
  seconds: SpecSeconds;
}

export interface FeaturePart {
  files: string[];
  seconds: number;
}

interface TimedSpec {
  file: string;
  seconds: number;
}

export function median(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

function longestFirst(a: TimedSpec, b: TimedSpec): number {
  return b.seconds - a.seconds || (a.file < b.file ? -1 : 1);
}

function balance(specs: readonly TimedSpec[], count: number): FeaturePart[] {
  const parts = Array.from({ length: count }, (): FeaturePart => ({ files: [], seconds: 0 }));
  for (const { file, seconds } of specs) {
    const shortest = parts.reduce((least, part) => part.seconds < least.seconds ? part : least);
    shortest.files.push(file);
    shortest.seconds += seconds;
  }
  return parts;
}

/**
 * Divides a feature's spec files into parts of at most `target` seconds, longest file first.
 * A file that needs the whole target runs alone. A file without a recorded time counts as the
 * median of its feature, or of all files when the feature is new.
 */
export function splitFeature(files: readonly string[], seconds: SpecSeconds, target: number, feature: string): FeaturePart[] {
  const recorded = seconds[feature] ?? {};
  const unrecorded = median(Object.values(recorded))
    ?? median(Object.values(seconds).flatMap((times) => Object.values(times)))
    ?? 0;
  const specs = files.map((file): TimedSpec => ({ file, seconds: recorded[file] ?? unrecorded })).sort(longestFirst);
  const alone = specs.filter((spec) => spec.seconds >= target).map((spec): FeaturePart => ({ files: [spec.file], seconds: spec.seconds }));
  const shared = specs.slice(alone.length);
  if (shared.length === 0) return alone;

  const total = shared.reduce((sum, spec) => sum + spec.seconds, 0);
  let count = Math.max(1, Math.ceil(total / target));
  let parts = balance(shared, count);
  while (parts.some((part) => part.seconds > target)) parts = balance(shared, ++count);
  return [...alone, ...parts];
}

export interface FeatureSelection {
  feature: string;
  serverSet: string;
  /** Spec files as timing keys under `packages/<feature>/test/e2e`; only a feature that lists them can be split. */
  specs?: string[];
}

/** One Playwright process: a whole feature, or one part of a split feature. */
export interface RunnerUnit {
  feature: string;
  part: number;
  parts: number;
  serverSet: string;
  projects: string[];
  /** Repository paths of the only spec files to run; empty runs the whole project. */
  files: string[];
  timeLimitSeconds: number;
}

export interface Runner {
  name: string;
  label: string;
  units: RunnerUnit[];
}

interface TimedUnit {
  unit: RunnerUnit;
  seconds: number;
}

const minimumTimeLimit = 5 * 60;
const timeLimitFactor = 3;

export const unitName = ({ feature, part, parts }: Pick<RunnerUnit, "feature" | "part" | "parts">) => parts > 1 ? `${feature} ${part}/${parts}` : feature;
/** File-safe name of a unit, used for its receipt, output and data directory. */
export const unitId = ({ feature, part }: Pick<RunnerUnit, "feature" | "part">) => `${feature}-${part}`;

function featureParts(selection: FeatureSelection, { seconds, targetSecondsPerRunner, featureOverheadSeconds }: SpecTimings): FeaturePart[] {
  const { feature, specs } = selection;
  if (specs?.length) return splitFeature(specs, seconds, targetSecondsPerRunner - featureOverheadSeconds, feature);
  const recorded = Object.values(seconds[feature] ?? {});
  const total = recorded.length
    ? recorded.reduce((sum, value) => sum + value, 0)
    : median(Object.values(seconds).flatMap((times) => Object.values(times))) ?? 0;
  return [{ files: [], seconds: total }];
}

function timedUnits(selection: FeatureSelection, timings: SpecTimings): TimedUnit[] {
  const { feature, serverSet } = selection;
  const parts = featureParts(selection, timings);
  return parts.map((part, index): TimedUnit => ({
    seconds: part.seconds,
    unit: {
      feature, part: index + 1, parts: parts.length, serverSet, projects: [feature],
      files: parts.length > 1 ? part.files.map((file) => `packages/${feature}/test/e2e/${file}`) : [],
      timeLimitSeconds: Math.max(minimumTimeLimit, Math.round(part.seconds * timeLimitFactor)),
    },
  }));
}

function longFileWarnings({ unit, seconds }: TimedUnit, capacity: number): string[] {
  if (seconds <= capacity) return [];
  return [`${unitName(unit)} takes ${Math.round(seconds)} s, over the ${capacity} s target; it gets a runner of its own`];
}

/** Longest first, each onto the first runner that still has room, so the same input gives the same runners. */
export function planRunners(features: readonly FeatureSelection[], timings: SpecTimings): { runners: Runner[]; warnings: string[] } {
  const { targetSecondsPerRunner, featureOverheadSeconds } = timings;
  const units = features.flatMap((feature) => timedUnits(feature, timings))
    .sort((a, b) => b.seconds - a.seconds || (unitId(a.unit) < unitId(b.unit) ? -1 : 1));
  const bins: { units: RunnerUnit[]; load: number }[] = [];
  for (const { unit, seconds } of units) {
    const load = seconds + featureOverheadSeconds;
    const bin = bins.find((candidate) => candidate.load + load <= targetSecondsPerRunner);
    if (bin) {
      bin.units.push(unit);
      bin.load += load;
    } else {
      bins.push({ units: [unit], load });
    }
  }
  return {
    runners: bins.map((bin, index) => ({ name: `runner-${index + 1}`, label: bin.units.map(unitName).join(", "), units: bin.units })),
    warnings: units.flatMap((unit) => longFileWarnings(unit, targetSecondsPerRunner - featureOverheadSeconds)),
  };
}

/**
 * Playwright file filters for a JSON list of repository paths. Playwright reads each filter as a
 * regular expression, so an unescaped path could also match another file.
 */
export function specFileFilters(specFiles: string | undefined): string[] {
  const files: unknown = JSON.parse(specFiles || "[]");
  if (!Array.isArray(files) || !files.every((file) => typeof file === "string" && file !== "")) {
    throw new Error("PLAYWRIGHT_SPEC_FILES must be a JSON list of spec file paths");
  }
  return files.map((file: string) => `/${file.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}$`);
}

/** Filters that match no file in the output of `playwright test --list`. */
export function unmatchedFilters(listing: string, filters: readonly string[]): string[] {
  const listed = [...listing.replaceAll("\\", "/").matchAll(/› (\S+?):\d+:\d+ ›/g)].map(([, file]) => file!);
  return filters.filter((filter) => !listed.some((file) => new RegExp(filter).test(file)));
}
