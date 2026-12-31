import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { ReviewVersion } from "../contracts/ui";
type ExperimentVersionContext = Partial<ReviewVersion> & { driverComment?: string | null; notes?: string | null };

type CornerSnapshot = { tempC?: number; wear?: number; pressure?: number; brakeTemp?: number };
type Range = { n: number; min: number; max: number; avg: number };

type RangeMetric = { label: string; unit: string; quantity?: "temperature" };
type TemperatureUnit = "C" | "F";

function temperatureText(celsius: number, unit: TemperatureUnit): string {
  return `${(unit === "F" ? celsius * (9 / 5) + 32 : celsius).toFixed(0)}°${unit}`;
}

function versionLine(test: ExperimentVersionContext, activeVersion: ReviewVersion | undefined): string {
  const active = activeVersion
    ? `This is NOT the active version. The active version is v${activeVersion.version} (${activeVersion.label}); changes apply to that one.`
    : "This is the active version.";
  return `Open version: v${test.version} (${test.label}). ${active}`;
}

function lapLine({ lapNumber, lapTime, isValid, invalidReason, experimentExcluded }: LapMeta): string {
  const invalid = isValid ? "" : ` (INVALID${invalidReason ? `: ${invalidReason}` : ""})`;
  return `Lap ${lapNumber} — ${lapTime.toFixed(3)}s${invalid}${experimentExcluded ? " (excluded from tuning aggregate)" : ""}`;
}

function bestSectorTime(laps: readonly LapMeta[], sectorIndex: number): number | undefined {
  return laps.reduce<number | undefined>((best, lap) => {
    const value = lap.sectorTimes?.[sectorIndex];
    return value == null || value <= 0 || (best != null && value >= best) ? best : value;
  }, undefined);
}

function sectorLine(times: readonly number[], laps: readonly LapMeta[]): string {
  const sectors = times.map((time, index) => {
    if (!(time > 0)) return `S${index + 1} —`;
    const best = bestSectorTime(laps, index);
    const delta = best != null ? time - best : null;
    return `S${index + 1} ${time.toFixed(3)}s${delta == null ? "" : delta <= 0.0005 ? " (best)" : ` (+${delta.toFixed(3)})`}`;
  });
  return `Sectors: ${sectors.join(", ")}`;
}

function tireLine(corners: Record<string, CornerSnapshot>, cornerKeys: readonly string[], unit: TemperatureUnit): string {
  const tires = cornerKeys.map((corner) => {
    const { tempC, wear, pressure, brakeTemp } = corners[corner];
    return `${corner} temp ${tempC === undefined ? "—" : temperatureText(tempC, unit)}, wear ${wear === undefined ? "—" : `${(wear * 100).toFixed(0)}%`}, pressure ${pressure === undefined ? "—" : `${pressure.toFixed(1)}psi`}, brake ${brakeTemp === undefined ? "—" : temperatureText(brakeTemp, unit)}`;
  });
  return `Tyres (end of lap): ${tires.join("; ")}`;
}

function issuesLine(issues: readonly TuneIssue[]): string {
  if (issues.length === 0) return "Detected issues: none.";
  return `Detected issues: ${issues.map((issue) => `${issue.kind}${issue.corner ? ` ${issue.corner}` : ""} (${issue.severity}) — ${issue.detail}`).join("; ")}`;
}

function rangeLines(sectors: readonly Record<string, Range>[], { label, unit, quantity }: RangeMetric, cornerKeys: readonly string[], temperatureUnit: TemperatureUnit): string[] {
  const isTemperature = quantity === "temperature";
  const show = (value: number) => (isTemperature ? temperatureText(value, temperatureUnit) : value.toFixed(0));
  const cornerRange = (corner: string, { n, min, max, avg }: Range) => (n === 0 ? `${corner} —` : `${corner} ${show(min)}-${show(max)} (avg ${show(avg)})`);
  return [
    `${label} ranges (min-max, ${isTemperature ? `°${temperatureUnit}` : unit}) by sector:`,
    ...sectors.map((sector, index) => `  S${index + 1}: ${cornerKeys.map((corner) => cornerRange(corner, sector[corner])).join(", ")}`),
  ];
}

/** Build compact context text matching currently rendered lap review. */
export function buildOpenLapContext({
  focusLap,
  sectorTimes,
  laps,
  corners,
  issues,
  ranges,
  metric,
  test,
  activeVersion,
  cornerKeys,
  temperatureUnit,
}: {
  focusLap?: LapMeta;
  sectorTimes: { times: number[] } | null;
  laps: LapMeta[];
  corners: Record<string, CornerSnapshot> | null;
  issues?: TuneIssue[];
  ranges: { sectors: Record<string, Range>[] } | null;
  metric: RangeMetric;
  test?: ExperimentVersionContext;
  /** Set when the experiment works on another version than the open one. */
  activeVersion?: ReviewVersion;
  cornerKeys: readonly string[];
  temperatureUnit: TemperatureUnit;
}): string | null {
  if (!focusLap) return null;
  const lines = ["CURRENTLY OPEN LAP REVIEW (visible to user):"];
  if (test?.version != null) lines.push(versionLine(test, activeVersion));
  lines.push(lapLine(focusLap));
  if (sectorTimes) lines.push(sectorLine(sectorTimes.times, laps));
  if (corners) lines.push(tireLine(corners, cornerKeys, temperatureUnit));
  if (issues) lines.push(issuesLine(issues));
  if (ranges) lines.push(...rangeLines(ranges.sectors, metric, cornerKeys, temperatureUnit));
  if (test?.driverComment) lines.push(`Driver comment: ${test.driverComment}`);
  if (test?.notes) lines.push(`Engineer notes: ${test.notes}`);
  return lines.join("\n");
}
