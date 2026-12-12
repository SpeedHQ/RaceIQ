import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { hasSemantic, isFiniteNumber, isPositiveInteger, readSemantic, readSeconds } from "./timing-common";

export interface RelativeRow {
  key: string;
  /** `ahead` / `behind` rows without a driver identity (AC Evo) are labelled by role. */
  role: "ahead" | "behind" | "car" | "player";
  position?: number;
  name?: string;
  /** Seconds relative to the player: negative = ahead on track, positive = behind. Native value, never computed. */
  gapS?: number;
  isPlayer: boolean;
}
export type RelativeProjection =
  | { state: "unsupported" }
  | { state: "waiting" }
  | { state: "live"; rows: readonly RelativeRow[] };

export const RELATIVE_MAX_AHEAD = 3;
export const RELATIVE_MAX_BEHIND = 3;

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

function projectIracing(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1): RelativeProjection {
  const gaps = array(readSemantic(schema, frame, "timing.competitor.relative-gap"));
  if (!gaps) return { state: "waiting" };
  const positions = array(readSemantic(schema, frame, "race.competitor.position")) ?? [];
  const names = array(readSemantic(schema, frame, "race.competitor.driver-name")) ?? [];
  const paceCars = array(readSemantic(schema, frame, "race.competitor.is-pace-car")) ?? [];
  const racePosition = readSemantic(schema, frame, "race.race-position");
  const playerIndex = isPositiveInteger(racePosition) ? uniqueIndex(positions, racePosition) : undefined;

  const ahead: RelativeRow[] = [];
  const behind: RelativeRow[] = [];
  let player: RelativeRow | undefined;
  for (let index = 0; index < gaps.length; index++) {
    if (paceCars[index] === true) continue;
    const gap = gaps[index];
    const position = positions[index];
    const row: RelativeRow = {
      key: `car-${index}`,
      role: "car",
      position: isPositiveInteger(position) ? position : undefined,
      name: nameOf(names[index]),
      gapS: isFiniteNumber(gap) ? gap : undefined,
      isPlayer: index === playerIndex,
    };
    if (row.isPlayer) {
      player = { ...row, role: "player" };
      continue;
    }
    if (row.gapS === undefined) continue;
    (row.gapS < 0 ? ahead : behind).push(row);
  }
  if (!ahead.length && !behind.length) return { state: "waiting" };
  // Furthest ahead first, so the nearest car ahead sits just above the player; nearest behind first.
  const nearestAhead = ahead.sort((a, b) => b.gapS! - a.gapS!).slice(0, RELATIVE_MAX_AHEAD).reverse();
  const nearestBehind = behind.sort((a, b) => a.gapS! - b.gapS!).slice(0, RELATIVE_MAX_BEHIND);
  return { state: "live", rows: [...nearestAhead, ...(player ? [player] : []), ...nearestBehind] };
}

function projectF1(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1): RelativeProjection {
  const positions = array(readSemantic(schema, frame, "race.competitor.position"));
  const gaps = array(readSemantic(schema, frame, "timing.competitor.gap-to-ahead"));
  const racePosition = readSemantic(schema, frame, "race.race-position");
  if (!positions || !gaps || !isPositiveInteger(racePosition)) return { state: "waiting" };
  const names = array(readSemantic(schema, frame, "race.competitor.driver-name")) ?? [];
  const playerIndex = uniqueIndex(positions, racePosition);
  if (playerIndex === undefined) return { state: "waiting" };
  const rowFor = (index: number, role: RelativeRow["role"], gapS: number | undefined): RelativeRow => ({
    key: `car-${index}`, role, position: positions[index] as number, name: nameOf(names[index]), gapS, isPlayer: role === "player",
  });
  const rows: RelativeRow[] = [];
  const aheadIndex = racePosition > 1 ? uniqueIndex(positions, racePosition - 1) : undefined;
  const behindIndex = uniqueIndex(positions, racePosition + 1);
  const gapAhead = gaps[playerIndex];
  if (aheadIndex !== undefined) rows.push(rowFor(aheadIndex, "ahead", isFiniteNumber(gapAhead) ? -gapAhead : undefined));
  rows.push(rowFor(playerIndex, "player", undefined));
  if (behindIndex !== undefined) {
    const gapBehind = gaps[behindIndex];
    rows.push(rowFor(behindIndex, "behind", isFiniteNumber(gapBehind) ? gapBehind : undefined));
  }
  return rows.length > 1 ? { state: "live", rows } : { state: "waiting" };
}

function projectNeighbours(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1): RelativeProjection {
  const rows: RelativeRow[] = [];
  let anyGap = false;
  if (hasSemantic(schema, "timing.gap-ahead-ms")) {
    const gap = readSeconds(schema, frame, "timing.gap-ahead-ms");
    anyGap ||= gap !== undefined;
    rows.push({ key: "ahead", role: "ahead", gapS: gap === undefined ? undefined : -gap, isPlayer: false });
  }
  if (hasSemantic(schema, "timing.gap-behind-ms")) {
    const gap = readSeconds(schema, frame, "timing.gap-behind-ms");
    anyGap ||= gap !== undefined;
    rows.push({ key: "behind", role: "behind", gapS: gap, isPlayer: false });
  }
  return anyGap ? { state: "live", rows } : { state: "waiting" };
}

/**
 * Relative rows from native gap channels only; no gap is ever computed from positions or distances.
 * Variant is chosen by which channels the schema defines (not `unavailable`), never by game id.
 */
export function projectRelative(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1): RelativeProjection {
  if (hasSemantic(schema, "timing.competitor.relative-gap")) return projectIracing(schema, frame);
  if (hasSemantic(schema, "timing.gap-ahead-ms") || hasSemantic(schema, "timing.gap-behind-ms")) return projectNeighbours(schema, frame);
  if (hasSemantic(schema, "race.competitor.position") && hasSemantic(schema, "timing.competitor.gap-to-ahead")) return projectF1(schema, frame);
  return { state: "unsupported" };
}
