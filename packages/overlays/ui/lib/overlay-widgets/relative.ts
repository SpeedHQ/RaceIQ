import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { LiveGapTrendData, LiveGapTrendNeighbour, LiveRiskLevel } from "@raceiq/shared/telemetry/live/gap-trend";
import { carRiskLevel } from "./risk";
import { hasSemantic, isFiniteNumber, isPositiveInteger, readSemantic, readSeconds } from "./timing-common";

export type RelativeTrend = LiveGapTrendNeighbour & { side: "ahead" | "behind" };

export type TrendOutcome = "gaining" | "losing" | "stable";

/** Player's outcome: ahead closing and behind opening are gains; null while no direction is known. */
export function trendOutcome(trend: RelativeTrend): TrendOutcome | null {
  if (trend.direction === null) return null;
  if (trend.direction === "stable") return "stable";
  return (trend.direction === "closing") === (trend.side === "ahead") ? "gaining" : "losing";
}

export interface RelativeRow {
  key: string;
  /** `ahead` / `behind` rows without a driver identity (AC Evo) are labelled by role. */
  role: "ahead" | "behind" | "car" | "player";
  position?: number;
  name?: string;
  /** Seconds relative to the player: negative = ahead on track, positive = behind. Native value, or the server-derived gap when the game reports none. */
  gapS?: number;
  isPlayer: boolean;
  /** Gap trend from `context.gapTrend`, set only on the nearest ahead / behind row whose gap or identity it describes. */
  trend?: RelativeTrend;
  /** Driver risk from `context.gapTrend`; null when the source does not grade risk or the row has no car identity. */
  risk: LiveRiskLevel | null;
}
export type RelativeProjection =
  | { state: "unsupported" }
  | { state: "waiting" }
  | { state: "live"; rows: readonly RelativeRow[] };

const RELATIVE_MAX_AHEAD = 3;
const RELATIVE_MAX_BEHIND = 3;

const array = (value: unknown): readonly unknown[] | undefined => Array.isArray(value) ? value : undefined;
const nameOf = (value: unknown): string | undefined => typeof value === "string" && value.trim() ? value : undefined;

function uniqueIndex(positions: readonly unknown[], position: number): number | undefined {
  let found: number | undefined;
  for (let index = 0; index < positions.length; index++) {
    if (positions[index] !== position) continue;
    if (found !== undefined) return undefined;
    found = index;
  }
  return found;
}

function iracingRow(index: number, gap: unknown, position: unknown, name: unknown, isPlayer: boolean): RelativeRow {
  return {
    key: `car-${index}`,
    role: "car",
    position: isPositiveInteger(position) ? position : undefined,
    name: nameOf(name),
    gapS: isFiniteNumber(gap) ? gap : undefined,
    isPlayer,
    risk: null,
  };
}

const finiteOr = (value: unknown, map: (gap: number) => number): number | undefined => isFiniteNumber(value) ? map(value) : undefined;

interface IracingColumns {
  gaps: readonly unknown[];
  positions: readonly unknown[];
  names: readonly unknown[];
  paceCars: readonly unknown[];
  playerIndex: number | undefined;
}

function readIracingColumns(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1): IracingColumns | undefined {
  const gaps = array(readSemantic(schema, frame, "timing.competitor.relative-gap"));
  if (!gaps) return undefined;
  const positions = array(readSemantic(schema, frame, "race.competitor.position")) ?? [];
  const racePosition = readSemantic(schema, frame, "race.race-position");
  return {
    gaps,
    positions,
    names: array(readSemantic(schema, frame, "race.competitor.driver-name")) ?? [],
    paceCars: array(readSemantic(schema, frame, "race.competitor.is-pace-car")) ?? [],
    playerIndex: isPositiveInteger(racePosition) ? uniqueIndex(positions, racePosition) : undefined,
  };
}

function partitionIracingRows({ gaps, positions, names, paceCars, playerIndex }: IracingColumns) {
  const ahead: RelativeRow[] = [];
  const behind: RelativeRow[] = [];
  let player: RelativeRow | undefined;
  for (let index = 0; index < gaps.length; index++) {
    if (paceCars[index] === true) continue;
    const row = iracingRow(index, gaps[index], positions[index], names[index], index === playerIndex);
    if (row.isPlayer) player = { ...row, role: "player" };
    else if (row.gapS !== undefined) (row.gapS < 0 ? ahead : behind).push(row);
  }
  return { ahead, behind, player };
}

function projectIracing(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1): RelativeProjection {
  const columns = readIracingColumns(schema, frame);
  if (!columns) return { state: "waiting" };
  const { ahead, behind, player } = partitionIracingRows(columns);
  if (!ahead.length && !behind.length) return { state: "waiting" };
  // Furthest ahead first, so the nearest car ahead sits just above the player; nearest behind first.
  const nearestAhead = ahead.sort((a, b) => b.gapS! - a.gapS!).slice(0, RELATIVE_MAX_AHEAD).reverse();
  const nearestBehind = behind.sort((a, b) => a.gapS! - b.gapS!).slice(0, RELATIVE_MAX_BEHIND);
  return { state: "live", rows: [...nearestAhead, ...(player ? [player] : []), ...nearestBehind] };
}

function f1NeighbourRows({ positions, names, gaps, racePosition, playerIndex }: {
  positions: readonly unknown[];
  names: readonly unknown[];
  gaps: readonly unknown[];
  racePosition: number;
  playerIndex: number;
}): RelativeRow[] {
  const rowFor = (index: number, role: RelativeRow["role"], gapS: number | undefined): RelativeRow => ({
    key: `car-${index}`, role, position: positions[index] as number, name: nameOf(names[index]), gapS, isPlayer: role === "player", risk: null,
  });
  const aheadIndex = racePosition > 1 ? uniqueIndex(positions, racePosition - 1) : undefined;
  const behindIndex = uniqueIndex(positions, racePosition + 1);
  return [
    aheadIndex === undefined ? undefined : rowFor(aheadIndex, "ahead", finiteOr(gaps[playerIndex], (gap) => -gap)),
    rowFor(playerIndex, "player", undefined),
    behindIndex === undefined ? undefined : rowFor(behindIndex, "behind", finiteOr(gaps[behindIndex], (gap) => gap)),
  ].filter((row) => row !== undefined);
}

function projectF1(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1): RelativeProjection {
  const positions = array(readSemantic(schema, frame, "race.competitor.position"));
  const gaps = array(readSemantic(schema, frame, "timing.competitor.gap-to-ahead"));
  const racePosition = readSemantic(schema, frame, "race.race-position");
  if (!positions || !gaps || !isPositiveInteger(racePosition)) return { state: "waiting" };
  const names = array(readSemantic(schema, frame, "race.competitor.driver-name")) ?? [];
  const playerIndex = uniqueIndex(positions, racePosition);
  if (playerIndex === undefined) return { state: "waiting" };
  const rows = f1NeighbourRows({ positions, names, gaps, racePosition, playerIndex });
  return rows.length > 1 ? { state: "live", rows } : { state: "waiting" };
}

interface NeighbourChannels { ahead: string; behind: string }
const PLACE_GAP_CHANNELS: NeighbourChannels = { ahead: "timing.gap-ahead-ms", behind: "timing.gap-behind-ms" };
const TRACK_GAP_CHANNELS: NeighbourChannels = { ahead: "timing.gap.car-ahead", behind: "timing.gap.car-behind" };

function nativeNeighbourGap(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1, channels: NeighbourChannels, side: "ahead" | "behind"): number | undefined {
  const gap = readSeconds(schema, frame, channels[side]);
  // LMU signs the gap to the car ahead negative.
  return gap !== undefined && channels === TRACK_GAP_CHANNELS && side === "ahead" ? Math.abs(gap) : gap;
}

function driverNameOf(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1, carId: string | null): string | undefined {
  if (carId === null) return undefined;
  const row = array(readSemantic(schema, frame, "race.competitor.car-index"))?.findIndex((car) => String(car) === carId) ?? -1;
  const name = row < 0 ? undefined : array(readSemantic(schema, frame, "race.competitor.driver-name"))?.[row];
  return typeof name === "string" && name ? name : undefined;
}

function neighbourRow(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1, channels: NeighbourChannels, side: "ahead" | "behind"): RelativeRow {
  const sign = side === "ahead" ? -1 : 1;
  const row: RelativeRow = { key: side, role: side, gapS: undefined, isPlayer: false, risk: null };
  const native = nativeNeighbourGap(schema, frame, channels, side);
  // Kunos games and LMU write 0 when there is no gap to report; AC Evo always does.
  const derived = frame.context.gapTrend?.[side];
  if (native !== undefined && native > 0) {
    if (channels !== TRACK_GAP_CHANNELS || !derived) return { ...row, gapS: sign * native };
    return { ...row, gapS: sign * native, name: driverNameOf(schema, frame, derived.carId), trend: { ...derived, side } };
  }
  return derived ? { ...row, gapS: sign * derived.gapS, trend: { ...derived, side } } : row;
}

function projectNeighbours(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1, channels: NeighbourChannels): RelativeProjection {
  const rows = (["ahead", "behind"] as const)
    .filter((side) => hasSemantic(schema, channels[side]))
    .map((side) => neighbourRow(schema, frame, channels, side));
  return rows.some((row) => row.gapS !== undefined) ? { state: "live", rows } : { state: "waiting" };
}

/**
 * Relative rows from native gap channels, or the server's `context.gapTrend` gaps when a neighbour channel is empty.
 * Variant is chosen by which channels the schema defines (not `unavailable`), never by game id.
 */
export function projectRelative(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1): RelativeProjection {
  const projection = projectVariant(schema, frame);
  return projection.state === "live" ? { state: "live", rows: attachRisk(attachTrends(projection.rows, frame.context.gapTrend), frame.context.gapTrend) } : projection;
}

function projectVariant(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1): RelativeProjection {
  if (hasSemantic(schema, "timing.competitor.relative-gap")) return projectIracing(schema, frame);
  for (const channels of [PLACE_GAP_CHANNELS, TRACK_GAP_CHANNELS]) {
    if (hasSemantic(schema, channels.ahead) || hasSemantic(schema, channels.behind)) return projectNeighbours(schema, frame, channels);
  }
  if (hasSemantic(schema, "race.competitor.position") && hasSemantic(schema, "timing.competitor.gap-to-ahead")) return projectF1(schema, frame);
  return { state: "unsupported" };
}

function nearestRow(rows: readonly RelativeRow[], side: "ahead" | "behind"): RelativeRow | undefined {
  const playerIndex = rows.findIndex((row) => row.isPlayer);
  if (playerIndex >= 0) return rows[playerIndex + (side === "ahead" ? -1 : 1)];
  return side === "ahead" ? rows.findLast((row) => row.role === "ahead") : rows.find((row) => row.role === "behind");
}

function matchesRow(row: RelativeRow, side: "ahead" | "behind", trend: LiveGapTrendNeighbour): boolean {
  return trend.carId === null ? row.key === side : row.key === `car-${trend.carId}`;
}

function attachTrends(rows: readonly RelativeRow[], gapTrend: LiveGapTrendData | null | undefined): readonly RelativeRow[] {
  if (!gapTrend) return rows;
  const matched = new Map<RelativeRow, RelativeTrend>();
  for (const side of ["ahead", "behind"] as const) {
    const trend = gapTrend[side];
    const row = trend ? nearestRow(rows, side) : undefined;
    if (trend && row && matchesRow(row, side, trend)) matched.set(row, { ...trend, side });
  }
  return matched.size ? rows.map((row) => matched.has(row) ? { ...row, trend: matched.get(row) } : row) : rows;
}

function rowCarId(row: RelativeRow, gapTrend: LiveGapTrendData): string | null {
  if (row.isPlayer) return null;
  if (row.key.startsWith("car-")) return row.key.slice("car-".length);
  return (row.key === "ahead" || row.key === "behind" ? gapTrend[row.key]?.carId : null) ?? null;
}

function attachRisk(rows: readonly RelativeRow[], gapTrend: LiveGapTrendData | null | undefined): readonly RelativeRow[] {
  if (!gapTrend) return rows;
  return rows.map((row) => ({ ...row, risk: carRiskLevel(gapTrend, rowCarId(row, gapTrend)) }));
}
