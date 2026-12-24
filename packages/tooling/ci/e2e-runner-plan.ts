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
