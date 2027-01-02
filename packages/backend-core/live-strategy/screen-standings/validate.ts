import type { OcrText, ScreenPenalty, ScreenRow, ScreenStandingsGame, ScreenStandingsRead } from "@raceiq/shared/telemetry/live/screen-standings";

/** One read decides, so an uncertain text is not used. */
export const CELL_CONFIDENCE = 0.8;
const POSITION_CONFIDENCE = 0.7;
const TELEMETRY_TOLERANCE_S = 0.5;
const ROUNDING = 1e-6;

const FORZA_GAP = /^[+-]\d{1,3}\.\d$/;
/** The sign is often lost at low resolution; the side comes from the color and the row's place. */
const AC_EVO_GAP = /^[+-]?\d{1,3}\.\d$/;
const AC_EVO_PLAYER_GAP = /^\+?0\.0$/;
const DID_NOT_FINISH = "DNF";
const LAP_TIME = /^\d{1,2}:\d{2}\.\d{3}$/;
const POSITION = /^\d{1,2}$/;
const CAR_NUMBER = /^\d{1,4}$/;
const DISTANCE_PENALTY = /^(\d{1,2}\.\d{3}) ?(MI|KM)$/;
const TIME_PENALTY: Record<ScreenStandingsGame, RegExp> = { "fm-2023": /^\+(\d{1,3}\.\d{2})$/, "ac-evo": /^\+(\d{1,3}\.\d)s$/ };

export type Side = "ahead" | "behind";
/** Gaps from telemetry to the nearest car on each side. */
export type TelemetryGaps = Readonly<Record<Side, number | null>>;

export type PenaltyCell = { state: "empty" } | { state: "unreadable" } | { state: "read"; penalty: ScreenPenalty };

export interface ValidatedCar {
  position: number;
  side: Side;
  /** Null when the cell holds a lap time or cannot be used. */
  gapS: number | null;
  /** Null when the gap cell is unreadable. */
  didNotFinish: boolean | null;
  name: OcrText | null;
  carNumber: string | null;
  penalty: PenaltyCell;
  pitStops: OcrText | null;
  offLap: boolean | null;
  inPit: boolean | null;
}

export interface ValidatedRead {
  playerPenalty: PenaltyCell;
  playerPitStops: OcrText | null;
  cars: ValidatedCar[];
  /** False when the board names the player but none of the other rows' gap cells made sense. */
  readable: boolean;
}

interface PlacedRow { row: ScreenRow; index: number; position: number }

const isBlank = ({ position, name, gap, penalty, carNumber }: ScreenRow): boolean => !position && !name && !gap && !penalty && !carNumber;

function textOf(cell: OcrText | null, confidence: number): string | null {
  return cell && cell.confidence >= confidence ? cell.text : null;
}

function positionOf({ position }: ScreenRow): number | null {
  const text = textOf(position, POSITION_CONFIDENCE);
  return text !== null && POSITION.test(text) && Number(text) > 0 ? Number(text) : null;
}

function penaltyOf(cell: OcrText | null, gameId: ScreenStandingsGame): PenaltyCell {
  if (!cell) return { state: "empty" };
  const { text, confidence } = cell;
  if (confidence < CELL_CONFIDENCE) return { state: "unreadable" };
  const seconds = Number(TIME_PENALTY[gameId].exec(text)?.[1] ?? 0);
  if (seconds > 0) return { state: "read", penalty: { kind: "time", seconds } };
  if (gameId === "ac-evo") return text === "DT" ? { state: "read", penalty: { kind: "drive-through" } } : { state: "unreadable" };
  const distance = DISTANCE_PENALTY.exec(text);
  if (!distance) return { state: "unreadable" };
  return { state: "read", penalty: { kind: "distance", value: Number(distance[1]), unit: distance[2] === "MI" ? "mi" : "km" } };
}

function carOf({ row, position }: PlacedRow, side: Side, gapS: number | null, gameId: ScreenStandingsGame): ValidatedCar {
  const number = textOf(row.carNumber, POSITION_CONFIDENCE);
  const gap = textOf(row.gap, CELL_CONFIDENCE);
  return {
    position, side, gapS,
    didNotFinish: gap === null ? null : gap === DID_NOT_FINISH,
    name: row.name,
    carNumber: number !== null && CAR_NUMBER.test(number) ? number : null,
    penalty: penaltyOf(row.penalty, gameId),
    pitStops: row.pitStops,
    offLap: gameId === "ac-evo" ? row.offLap : null,
    inPit: gameId === "ac-evo" ? row.inPit : null,
  };
}

const isGapUnderstood = ({ gapS, didNotFinish }: ValidatedCar): boolean => gapS !== null || didNotFinish === true;

function placedRows(rows: readonly ScreenRow[]): PlacedRow[] | null {
  const placed = rows.flatMap((row, index) => {
    const position = positionOf(row);
    return position === null ? [] : [{ row, index, position }];
  });
  return new Set(placed.map(({ position }) => position)).size === placed.length ? placed : null;
}

const isPlayerRowHidden = (rows: readonly ScreenRow[], player: PlacedRow): boolean =>
  player.row.isPlayer === false || rows.some(({ isPlayer }, index) => isPlayer === true && index !== player.index);

function forzaGap(gap: OcrText | null, side: Side): number | null {
  const text = textOf(gap, CELL_CONFIDENCE);
  if (text === null || !FORZA_GAP.test(text)) return null;
  const value = Number(text.slice(1));
  return value === 0 || (text[0] === "+") === (side === "ahead") ? value : null;
}

function validateForza({ gameId, rows }: ScreenStandingsRead, placed: readonly PlacedRow[], player: PlacedRow): ValidatedRead | null {
  if (placed.some(({ position }, index) => index > 0 && position <= placed[index - 1]!.position)) return null;
  if (isPlayerRowHidden(rows, player) || (player.row.gap && FORZA_GAP.test(player.row.gap.text))) return null;
  const cars = placed.flatMap((entry) => {
    const { position, row } = entry;
    const places = position - player.position;
    // The leader's gap is not to the player, so its row only counts as the car ahead.
    if (places === 0 || (position === 1 && places !== -1)) return [];
    const side = places < 0 ? "ahead" : "behind";
    return [carOf(entry, side, Math.abs(places) === 1 ? forzaGap(row.gap, side) : null, gameId)];
  });
  const isAlone = rows.every((row) => row === player.row || isBlank(row));
  return { playerPenalty: penaltyOf(player.row.penalty, gameId), playerPitStops: player.row.pitStops, cars, readable: isAlone || cars.some(isGapUnderstood) };
}

const SIDE_COLOR = { ahead: "green", behind: "red" } as const;

function acEvoGap({ gap, gapColor }: ScreenRow, side: Side): number | null {
  const text = textOf(gap, CELL_CONFIDENCE);
  if (text === null || !AC_EVO_GAP.test(text) || gapColor !== SIDE_COLOR[side]) return null;
  const sign = /^[+-]/.exec(text)?.[0];
  if (sign && sign !== (side === "ahead" ? "-" : "+")) return null;
  return Math.abs(Number(text));
}

/** Drops the rows that break the order, both of them when nothing shows which one is wrong. Cars run from the player outwards. */
function inOrder(cars: readonly ValidatedCar[]): ValidatedCar[] {
  let kept = [...cars];
  for (;;) {
    const conflicts = kept.map((car, index) => kept.filter((other, otherIndex) =>
      car.gapS !== null && other.gapS !== null && (otherIndex < index ? other.gapS > car.gapS : other.gapS < car.gapS)).length);
    const most = Math.max(0, ...conflicts);
    if (most === 0) return kept;
    kept = kept.filter((_, index) => conflicts[index]! < most);
  }
}

function agreesWithTelemetry(cars: readonly ValidatedCar[], nearestPosition: number | null, telemetryS: number | null): boolean {
  const nearest = cars.find(({ gapS }) => gapS !== null);
  if (telemetryS === null || !nearest) return true;
  const difference = nearest.gapS! - telemetryS;
  // A farther car stands in for a nearest one without a gap, so it only has to be no nearer.
  return difference >= -TELEMETRY_TOLERANCE_S - ROUNDING && (nearest.position !== nearestPosition || difference <= TELEMETRY_TOLERANCE_S + ROUNDING);
}

function validateAcEvo({ gameId, rows }: ScreenStandingsRead, placed: readonly PlacedRow[], player: PlacedRow, telemetry: TelemetryGaps): ValidatedRead | null {
  const playerGap = textOf(player.row.gap, CELL_CONFIDENCE);
  if (player.row.isPlayer !== true || isPlayerRowHidden(rows, player)) return null;
  if (playerGap === null || !(AC_EVO_PLAYER_GAP.test(playerGap) || LAP_TIME.test(playerGap))) return null;
  const sideCars = (side: Side): ValidatedCar[] => {
    const outwards = side === "ahead" ? placed.filter(({ index }) => index < player.index).reverse() : placed.filter(({ index }) => index > player.index);
    const nearestIndex = player.index + (side === "ahead" ? -1 : 1);
    const cars = outwards
      .filter(({ row }) => row.gapColor === null || row.gapColor === SIDE_COLOR[side])
      .map((entry) => carOf(entry, side, acEvoGap(entry.row, side), gameId));
    const kept = inOrder(cars);
    const nearestPosition = outwards.find(({ index }) => index === nearestIndex)?.position ?? null;
    return agreesWithTelemetry(kept, nearestPosition, telemetry[side]) ? kept : [];
  };
  const cars = [...sideCars("ahead"), ...sideCars("behind")];
  const others = rows.filter((row) => row !== player.row && !isBlank(row));
  const readable = others.length === 0 || cars.some(isGapUnderstood) || others.some(({ gap }) => gap !== null && LAP_TIME.test(gap.text));
  return { playerPenalty: penaltyOf(player.row.penalty, gameId), playerPitStops: player.row.pitStops, cars, readable };
}

const NO_TELEMETRY_GAPS: TelemetryGaps = { ahead: null, behind: null };

/** Null rejects the whole read; text is never repaired. See docs/adr/0038-read-standings-from-the-screen.md. */
export function validateScreenRead(read: ScreenStandingsRead, playerPosition: number, telemetry: TelemetryGaps = NO_TELEMETRY_GAPS): ValidatedRead | null {
  const placed = placedRows(read.rows);
  const player = placed?.find(({ position }) => position === playerPosition);
  if (!placed || !player) return null;
  return read.gameId === "fm-2023" ? validateForza(read, placed, player) : validateAcEvo(read, placed, player, telemetry);
}
