import { pitLaneState } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { isCautionStatus } from "@raceiq/live-engineer-core/race-events/status";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { EngineerCatchEstimate } from "@raceiq/shared/racing/live/engineer-questions";
import { raceLap } from "@raceiq/shared/racing/live/race-time-left";
import type { F1ExtendedData } from "@raceiq/shared/telemetry/f1-2025";
import type { LiveGapTrendData, LiveGapTrendNeighbour, LiveTrackedCar } from "@raceiq/shared/telemetry/live/gap-trend";
import type { ScreenCar, ScreenPenalty, ScreenStandings } from "@raceiq/shared/telemetry/live/screen-standings";
import type { LmuCompetitor } from "@raceiq/shared/telemetry/lmu";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { estimateCatch, type CatchInput } from "./catch-estimate";
import { isRaceSession } from "./race-session";
import { matchLabels, normaliseLabel } from "./segment-lap-history";
import { appendWithCap } from "./tracker-math";

const CROSSINGS_KEPT = 10;
const SAMPLE_INTERVAL_MS = 500;
const MAX_GAP_S = 1800;
/** The board and the telemetry show the same car when their gaps are this close. */
export const SAME_CAR_S = 0.5;
const PIT_CLASSIFICATIONS: Partial<Record<LapClassification, true>> = { out_lap: true, in_lap: true, pit_lap: true };
const SCREEN_CAR_PREFIX = "screen:";

/** The id of a car that only the standings board shows. It names a place, not a car. */
export const screenCarId = (position: number): string => `${SCREEN_CAR_PREFIX}${position}`;
export const isScreenCarId = (carId: string): boolean => carId.startsWith(SCREEN_CAR_PREFIX);

type NativeValues = Readonly<Record<string, unknown>>;
export type CarRelation = "ahead" | "behind";

export interface RaceCar {
  id: string;
  name: string | null;
  /** Race number on the car. */
  number: string | null;
  isPlayer: boolean;
  position: number | null;
  classId: string | null;
  classPosition: number | null;
  lapsComplete: number | null;
  /** Fraction of the current lap already driven, 0..1. */
  lapFraction: number | null;
  /** Distance into the current lap, for games that do not give the fraction; negative before the line at a race start. */
  lapDistanceM: number | null;
  /** The game's own estimate of the time driven in this lap, and of a whole lap. */
  timeIntoLapS: number | null;
  estimatedLapS: number | null;
  speedMps: number | null;
  /** World position, only for games that give neither. */
  worldX: number | null;
  worldZ: number | null;
  currentLapTimeS: number | null;
  inPit: boolean | null;
  lastLapS: number | null;
  bestLapS: number | null;
  lastLapValid: boolean | null;
  tyreCompound: string | null;
  tyreAgeLaps: number | null;
  virtualEnergyFraction: number | null;
  /** Each is filled only for games whose gap source it is. */
  gapToAheadS: number | null;
  gapToLeaderS: number | null;
  /** Signed time on track, positive when ahead; whole laps are not counted. Known for cars that RaceIQ follows itself, and outside races. */
  trackGapS: number | null;
  incidents: number | null;
  trackCuts: number | null;
  /** Known only for cars shown on the in-game standings board. */
  board: BoardEntry | null;
}

interface BoardEntry {
  /** Side on track in AC Evo and in the race in Forza. */
  side: CarRelation;
  /** Signed like `signedGapS`. Null when telemetry gives this car's gap, or the board shows none. */
  gapS: number | null;
  didNotFinish: boolean;
  penalty: ScreenPenalty | null;
  /** Null when unclear, or when the board does not count stops. */
  pitStops: number | null;
  /** The car is not on the player's lap; null when the game does not say. */
  offLap: boolean | null;
}

export interface RaceField {
  gameId: GameId;
  /** Null when the game does not name the session. */
  isRace: boolean | null;
  lap: number;
  caution: boolean | null;
  playerInPit: boolean | null;
  player: RaceCar | null;
  /** Every car the game reports, including the player. */
  cars: readonly RaceCar[];
  /** ACC reports time gaps only for the cars directly around the player. */
  neighbourGapS: Record<CarRelation, number | null>;
  /** AC Evo only, because it reports where the cars are but not their order: the nearest cars on track. */
  onTrack: OnTrackCars | null;
  /** What the game shows on its standings board, for games whose telemetry leaves other cars out. */
  standings: ScreenStandings | null;
}

type OnTrackCars = Record<CarRelation, RaceCar | null>;

interface LapReport {
  /** Native lap counter of the lap's own packets. */
  lap: number;
  isValid: boolean;
  classification: LapClassification | null;
}

export interface GapCrossing {
  /** The lap that ended at this crossing. */
  lap: number;
  field: RaceField;
  /** Signed gaps by car: positive when the car was ahead of the player. */
  gaps: ReadonlyMap<string, number>;
  /** What was seen during the lap that ended. */
  caution: boolean;
  playerPitted: boolean;
  pittedCars: ReadonlySet<string>;
}

export type CarLookup =
  | { status: "ok"; car: RaceCar; relation: CarRelation }
  | { status: "unavailable"; reason: string }
  | { status: "ambiguous"; options: string[] };

interface GapReport {
  /** Null outside races and when the game gives no gap to this car. */
  gapS: number | null;
  /** Target's best lap minus the player's; only outside races. */
  bestLapDeltaS: number | null;
  catch: EngineerCatchEstimate | null;
  limitations: string[];
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const finiteOf = (value: unknown): number | null => finite(value) ? value : null;
const positive = (value: unknown): number | null => finite(value) && value > 0 ? value : null;
const notNegative = (value: unknown): number | null => finite(value) && value >= 0 ? value : null;
const fractionOf = (value: unknown): number | null => finite(value) && value >= 0 && value <= 1 ? value : null;
const gapOf = (value: unknown): number | null => finite(value) && value > 0 && value <= MAX_GAP_S ? value : null;
const textOf = (value: unknown): string | null => typeof value === "string" && value.trim() !== "" ? value.trim() : null;
const flagOf = (value: unknown): boolean | null => typeof value === "boolean" ? value : null;
const itemAt = (values: unknown, index: number): unknown => Array.isArray(values) ? values[index] : undefined;

function car(id: string, isPlayer: boolean, known: Partial<RaceCar>): RaceCar {
  return {
    id, isPlayer,
    name: null, number: null, trackGapS: null, incidents: null, trackCuts: null, position: null, classId: null, classPosition: null, lapsComplete: null, lapFraction: null, lapDistanceM: null, timeIntoLapS: null, estimatedLapS: null, speedMps: null, worldX: null, worldZ: null, currentLapTimeS: null, inPit: null,
    lastLapS: null, bestLapS: null, lastLapValid: null, tyreCompound: null, tyreAgeLaps: null, virtualEnergyFraction: null, gapToAheadS: null, gapToLeaderS: null, board: null,
    ...known,
  };
}

function f1Cars(f1: F1ExtendedData): RaceCar[] {
  return f1.grid.filter((entry) => entry.connected !== false && entry.position > 0).map((entry, index) => car(String(entry.carIndex ?? index), entry.isPlayer === true, {
    name: textOf(entry.name),
    position: entry.position,
    classId: textOf(entry.classId),
    classPosition: positive(entry.classPosition),
    lapsComplete: entry.currentLapNum === undefined ? null : notNegative(entry.currentLapNum - 1),
    lapDistanceM: finiteOf(entry.lapDistance),
    speedMps: notNegative(entry.speed),
    currentLapTimeS: notNegative(entry.currentLapTime),
    inPit: entry.pitState === undefined ? null : entry.pitState !== "out",
    lastLapS: positive(entry.lastLapTime),
    bestLapS: positive(entry.bestLapTime),
    // The validity belongs to the completed lap of the same history packet, which can trail the lap counter.
    lastLapValid: entry.completedLapNumber === (entry.currentLapNum ?? 0) - 1 ? flagOf(entry.lastLapValid) : null,
    tyreCompound: entry.tyreCompound === "unknown" ? null : textOf(entry.tyreCompound),
    tyreAgeLaps: entry.tyreCompound === "unknown" ? null : notNegative(entry.tyreAge),
    gapToAheadS: gapOf(entry.gapToCarAhead),
  }));
}

function iracingCars(packet: TelemetryPacket, native: NativeValues | undefined): RaceCar[] {
  const { iracing } = packet;
  return (iracing?.competitors ?? []).map((entry) => {
    const position = positive(entry.position);
    return car(String(entry.carIndex), entry.carIndex === iracing?.driverCarIdx, {
      name: textOf(entry.driverName),
      position,
      classId: textOf(entry.carClassIdString),
      classPosition: positive(entry.classPosition),
      lapsComplete: notNegative(entry.lapsComplete),
      lapFraction: fractionOf(itemAt(native?.CarIdxLapDistPct, entry.carIndex)),
      timeIntoLapS: notNegative(itemAt(native?.CarIdxEstTime, entry.carIndex)),
      inPit: entry.onPitRoad,
      lastLapS: positive(entry.lastLapTime),
      bestLapS: positive(entry.bestLapTime),
      gapToLeaderS: position === 1 ? 0 : gapOf(itemAt(native?.CarIdxF2Time, entry.carIndex)),
    });
  });
}

function lmuCars(competitors: readonly LmuCompetitor[]): RaceCar[] {
  return competitors.map((entry) => {
    const read = (semanticId: string): unknown => {
      const channel = entry.channels[semanticId];
      return channel?.state === "ok" ? channel.value : undefined;
    };
    const position = positive(read("race.competitor.position"));
    return car(`${entry.vehicleId}/${entry.incarnation}`, entry.isPlayer, {
      name: textOf(read("identity.competitor.driver-name")),
      position,
      classId: textOf(read("identity.competitor.vehicle-class")),
      classPosition: positive(read("race.competitor.class-position")),
      lapsComplete: notNegative(read("race.competitor.total-laps")),
      lapFraction: fractionOf(read("race.competitor.lap-fraction")),
      timeIntoLapS: notNegative(read("race.competitor.time-into-lap-estimate")),
      estimatedLapS: positive(read("race.competitor.estimated-lap-time")),
      speedMps: notNegative(read("motion.competitor.speed")),
      inPit: flagOf(read("race.competitor.in-pits")),
      lastLapS: positive(read("race.competitor.last-lap-time")),
      bestLapS: positive(read("race.competitor.best-lap-time")),
      virtualEnergyFraction: fractionOf(read("fuel.competitor.virtual-energy")),
      gapToLeaderS: position === 1 ? 0 : gapOf(read("race.competitor.time-behind-leader")),
    });
  });
}

function accCars(packet: TelemetryPacket): RaceCar[] {
  const { acc } = packet;
  if (!acc?.broadcastCarIndex) return [];
  const cars: RaceCar[] = [];
  acc.broadcastCarIndex.forEach((carIndex, row) => {
    if (acc.broadcastConnected?.[row] === false) return;
    const pitStatus = acc.broadcastPitStatus?.[row];
    cars.push(car(String(carIndex), carIndex === acc.broadcastPlayerCarIndex, {
      name: textOf(acc.broadcastDriverName?.[row]),
      position: positive(acc.broadcastPosition?.[row]),
      classId: textOf(acc.broadcastCarClassId?.[row]),
      lapsComplete: notNegative(acc.broadcastLapsComplete?.[row]),
      speedMps: notNegative(acc.broadcastSpeed?.[row]),
      worldX: finiteOf(acc.broadcastPositionX?.[row]),
      worldZ: finiteOf(acc.broadcastPositionZ?.[row]),
      inPit: pitStatus === undefined ? null : pitStatus !== "out",
      lastLapS: positive(acc.broadcastLastLapTime?.[row]),
      bestLapS: positive(acc.broadcastBestLapTime?.[row]),
      lastLapValid: flagOf(acc.broadcastLastLapValid?.[row]),
    }));
  });
  const ranked = cars.filter(({ position, classId }) => position !== null && classId !== null).sort((a, b) => a.position! - b.position!);
  const places = new Map<string, number>();
  for (const entry of ranked) {
    const place = (places.get(entry.classId!) ?? 0) + 1;
    places.set(entry.classId!, place);
    entry.classPosition = place;
  }
  return cars;
}

function carsOf(packet: TelemetryPacket, native: NativeValues | undefined): RaceCar[] {
  if (packet.gameId === "f1-2025") return packet.f1 ? f1Cars(packet.f1) : [];
  if (packet.gameId === "iracing") return iracingCars(packet, native);
  if (packet.gameId === "lmu") return lmuCars(packet.lmuContext?.competitors ?? []);
  return packet.gameId === "acc" ? accCars(packet) : [];
}

function acEvoPlayer(packet: TelemetryPacket, trend: LiveGapTrendData | null): RaceCar | null {
  const id = packet.acc?.acEvo?.playerCarIndex ?? packet.acc?.acEvo?.playerSlot;
  if (id === undefined) return null;
  return car(String(id), true, {
    position: positive(packet.RacePosition), lastLapS: trend?.playerPace?.lastLapS ?? null, bestLapS: trend?.playerPace?.bestLapS ?? null,
  });
}

function onTrackCar(neighbour: LiveGapTrendNeighbour | null | undefined): RaceCar | null {
  if (!neighbour?.carId) return null;
  return car(neighbour.carId, false, { lastLapS: neighbour.pace?.lastLapS ?? null, bestLapS: neighbour.pace?.bestLapS ?? null });
}

type FieldCars = Pick<RaceField, "cars" | "onTrack" | "neighbourGapS">;

/** A car that RaceIQ follows from its positions, with the name the standings board gave it. */
export interface TrackedCar extends LiveTrackedCar {
  name: string | null;
}

const trackedCar = ({ carId, gapS, ...known }: TrackedCar): RaceCar => car(carId, false, { ...known, trackGapS: gapS });

function acEvoCars(packet: TelemetryPacket, trend: LiveGapTrendData | null, tracked: readonly TrackedCar[]): FieldCars {
  const player = acEvoPlayer(packet, trend);
  const others = tracked.map(trackedCar);
  const near = (neighbour: LiveGapTrendNeighbour | null | undefined): RaceCar | null => {
    const found = onTrackCar(neighbour);
    return others.find(({ id }) => id === found?.id) ?? found;
  };
  const onTrack = { ahead: near(trend?.ahead), behind: near(trend?.behind) };
  const nearest = [onTrack.ahead, onTrack.behind].filter((entry) => entry !== null);
  return {
    cars: player ? [player, ...nearest, ...others.filter((entry) => !nearest.includes(entry))] : [],
    onTrack,
    neighbourGapS: { ahead: trend?.ahead?.gapS ?? null, behind: trend?.behind?.gapS ?? null },
  };
}

const boardEntry = ({ side, didNotFinish, penalty, pitStops, offLap }: ScreenCar, gapS: number | null): BoardEntry => ({ side, gapS, didNotFinish, penalty, pitStops, offLap });

function boardCar(shown: ScreenCar, known: readonly RaceCar[]): RaceCar {
  const gapS = shown.gapS === null || shown.side === "ahead" ? shown.gapS : -shown.gapS;
  const followed = known.find(({ name, isPlayer }) => !isPlayer && name !== null && name === shown.name);
  return car(followed?.id ?? screenCarId(shown.position), false, { ...followed, name: shown.name, position: shown.position, inPit: shown.inPit, board: boardEntry(shown, gapS) });
}

const nearestShown = ({ cars }: ScreenStandings, side: CarRelation): ScreenCar | null =>
  cars.reduce<ScreenCar | null>((nearest, shown) => shown.side === side && shown.gapS !== null && shown.gapS < (nearest?.gapS ?? Infinity) ? shown : nearest, null);

const isSameGap = (shown: ScreenCar, gapS: number | null): boolean => gapS !== null && Math.abs(shown.gapS! - gapS) <= SAME_CAR_S;

/** Adds what the board shows. The nearest cars that telemetry already knows keep its more exact gap. */
function withBoard({ cars, onTrack, neighbourGapS }: FieldCars, packet: TelemetryPacket, standings: ScreenStandings): FieldCars {
  const listed = new Set<ScreenCar>();
  const known = { ahead: onTrack?.ahead ?? null, behind: onTrack?.behind ?? null };
  for (const side of ["ahead", "behind"] as const) {
    const nearest = known[side];
    if (!nearest) continue;
    const closest = nearestShown(standings, side);
    const shown = standings.cars.find(({ name }) => name !== null && name === nearest.name) ?? (closest && isSameGap(closest, neighbourGapS[side]) ? closest : null);
    if (!shown || listed.has(shown)) continue;
    listed.add(shown);
    known[side] = { ...nearest, name: shown.name, position: shown.position, inPit: nearest.inPit ?? shown.inPit, board: boardEntry({ ...shown, side }, null) };
  }
  const player = cars.find(({ isPlayer }) => isPlayer) ?? car("player", true, { position: positive(packet.RacePosition) });
  const others = standings.cars.filter((shown) => !listed.has(shown)).map((shown) => boardCar(shown, cars));
  const placed = [player, known.ahead, known.behind, ...others].filter((entry) => entry !== null);
  const elsewhere = cars.filter(({ id, isPlayer }) => !isPlayer && !placed.some((entry) => entry.id === id));
  return { cars: [...placed, ...elsewhere], onTrack: onTrack && known, neighbourGapS };
}

function lapProgressS({ timeIntoLapS, lapFraction, lapDistanceM }: RaceCar, lapS: number, trackLengthM: number | null): number | null {
  if (timeIntoLapS !== null) return timeIntoLapS;
  const fraction = lapFraction ?? (trackLengthM === null || lapDistanceM === null ? null : lapDistanceM / trackLengthM);
  return fraction === null ? null : fraction * lapS;
}

function trackGapTo(player: RaceCar, target: RaceCar, trackLengthM: number | null): number | null {
  const lapS = player.estimatedLapS ?? player.bestLapS ?? player.lastLapS ?? target.bestLapS ?? target.lastLapS;
  if (lapS === null || player.inPit || target.inPit) return null;
  const own = lapProgressS(player, lapS, trackLengthM);
  const other = lapProgressS(target, lapS, trackLengthM);
  if (own === null || other === null) return null;
  const gap = other - own;
  return gap - lapS * Math.round(gap / lapS);
}

/** Outside races the positions follow the best laps, so only the track tells how far away a car is. */
function withTrackGaps(reported: FieldCars, packet: TelemetryPacket): FieldCars {
  const player = reported.cars.find(({ isPlayer }) => isPlayer);
  if (!player || isRaceSession(packet) !== false) return reported;
  const trackLengthM = positive(packet.f1?.trackLength);
  return { ...reported, cars: reported.cars.map((entry) => entry.isPlayer ? entry : { ...entry, trackGapS: trackGapTo(player, entry, trackLengthM) }) };
}

function reportedCars(packet: TelemetryPacket, native: NativeValues | undefined): FieldCars {
  const neighbours = packet.gameId === "acc" ? packet.acc : undefined;
  return {
    cars: carsOf(packet, native),
    onTrack: null,
    neighbourGapS: { ahead: gapOf((neighbours?.gapAheadMs ?? 0) / 1000), behind: gapOf((neighbours?.gapBehindMs ?? 0) / 1000) },
  };
}


function cautionOf(packet: TelemetryPacket): boolean | null {
  const { f1, iracing, lmu, acc } = packet;
  if (f1) {
    if (f1.safetyCarStatus === undefined && f1.flagStatus === undefined) return null;
    return isCautionStatus("race.safety-car-status", f1.safetyCarStatus) || isCautionStatus("race.flag-status", f1.flagStatus);
  }
  if (iracing) return iracing.sessionFlags === undefined ? null : isCautionStatus("session.session-flags", iracing.sessionFlags);
  if (lmu) return lmu.yellowFlagState === undefined ? null : isCautionStatus("race.yellow-flag-state", lmu.yellowFlagState);
  return acc?.flagStatus === undefined ? null : isCautionStatus("race.flag-status", acc.flagStatus);
}

/**
 * Every car the game reports in this packet, in one shape. Values the game does not provide stay null.
 * AC Evo's cars come from the gap trend that the callouts use, and Forza's from the standings board.
 */
export function readRaceField(packet: TelemetryPacket, native?: NativeValues, trend: LiveGapTrendData | null = null, standings: ScreenStandings | null = null, tracked: readonly TrackedCar[] = []): RaceField {
  const reported = packet.gameId === "ac-evo" ? acEvoCars(packet, trend, tracked) : withTrackGaps(reportedCars(packet, native), packet);
  const { cars, onTrack, neighbourGapS } = standings ? withBoard(reported, packet, standings) : reported;
  const player = cars.find(({ isPlayer }) => isPlayer) ?? null;

  return {
    gameId: packet.gameId,
    // The board is only read in a race.
    isRace: standings ? true : isRaceSession(packet),
    lap: packet.LapNumber,
    caution: cautionOf(packet),
    playerInPit: pitLaneState(packet) ?? player?.inPit ?? null,
    player,
    cars,
    neighbourGapS,
    onTrack,
    standings,
  };
}

/** Sum of the gaps between two positions; null when a car in between is missing. */
function gapThroughPositions(cars: readonly RaceCar[], from: number, to: number): number | null {
  let total = 0;
  for (let position = from + 1; position <= to; position++) {
    const gap = cars.find((entry) => entry.position === position)?.gapToAheadS ?? null;
    if (gap === null) return null;
    total += gap;
  }
  return total;
}

function neighbourGap(field: RaceField, player: RaceCar, target: RaceCar): number | null {
  if (player.classId === null || player.classId !== target.classId) return null;
  if (target.position === player.position! - 1) return field.neighbourGapS.ahead;
  return target.position === player.position! + 1 && field.neighbourGapS.behind !== null ? -field.neighbourGapS.behind : null;
}

function onTrackGap({ isRace, neighbourGapS }: RaceField, { ahead, behind }: OnTrackCars, target: RaceCar): number | null {
  if (isRace === false) return null;
  if (target.id === ahead?.id) return neighbourGapS.ahead;
  return target.id === behind?.id && neighbourGapS.behind !== null ? -neighbourGapS.behind : null;
}

/** F1 25 reports each car's gap to the car in front of it. */
function gapFromIntervals(cars: readonly RaceCar[], own: number, other: number): number | null {
  if (other < own) return gapThroughPositions(cars, other, own);
  const gap = gapThroughPositions(cars, own, other);
  return gap === null ? null : -gap;
}

/** Null when the gaps to the leader do not fit the order of the two cars. */
function gapFromLeader(player: RaceCar, target: RaceCar, isAhead: boolean): number | null {
  if (player.gapToLeaderS === null || target.gapToLeaderS === null) return null;
  const gap = player.gapToLeaderS - target.gapToLeaderS;
  if (isAhead) return gapOf(gap);
  return gap < 0 ? gap : null;
}

function gapInRace(field: RaceField, player: RaceCar, target: RaceCar): number | null {
  if (player.position === null || target.position === null || player.position === target.position) return null;
  if (field.gameId === "acc") return neighbourGap(field, player, target);
  if (field.gameId === "f1-2025") return gapFromIntervals(field.cars, player.position, target.position);
  return gapFromLeader(player, target, target.position < player.position);
}

/** Seconds between the player and a car, positive when the car is ahead. Null when the game gives no gap for it. */
export function signedGapS(field: RaceField, target: RaceCar): number | null {
  if (target.board?.gapS != null) return target.board.gapS;
  if (field.onTrack) return onTrackGap(field, field.onTrack, target);
  return field.player && field.isRace === true ? gapInRace(field, field.player, target) : null;
}

/** Whether a car is a lap or more away, on either side. */
export function isLapped(field: RaceField, target: RaceCar): boolean {
  const { player } = field;
  if (!player || player.lapsComplete === null || target.lapsComplete === null) return false;
  const laps = target.lapsComplete - player.lapsComplete;
  if (player.lapFraction !== null && target.lapFraction !== null) return Math.abs(laps + target.lapFraction - player.lapFraction) >= 1;
  if (Math.abs(laps) !== 1) return Math.abs(laps) > 1;
  // One lap apart by counter also describes two close cars on either side of the line.
  const [leading, trailing] = laps > 0 ? [target, player] : [player, target];
  if (leading.currentLapTimeS !== null && trailing.currentLapTimeS !== null) return leading.currentLapTimeS >= trailing.currentLapTimeS;
  const gap = signedGapS(field, target);
  return gap !== null && player.lastLapS !== null && Math.abs(gap) >= player.lastLapS;
}

function describeCar({ name, number, classPosition, position }: RaceCar): string {
  const place = classPosition ?? position;
  return `${name ?? (number === null ? "Unnamed car" : `Car ${number}`)}${place === null ? "" : ` (P${place})`}`;
}

function relationTo(player: RaceCar, target: RaceCar): CarRelation {
  const [own, other] = player.position !== null && target.position !== null ? [player.position, target.position] : [player.classPosition ?? 0, target.classPosition ?? 0];
  return other < own ? "ahead" : "behind";
}

const unavailable = (reason: string): CarLookup => ({ status: "unavailable", reason });

/** The car directly ahead of or behind the player in class, skipping positions nobody holds. */
function classNeighbour(classmates: readonly RaceCar[], player: RaceCar, relation: CarRelation): RaceCar | null {
  let nearest: RaceCar | null = null;
  for (const entry of classmates) {
    if (entry.isPlayer || entry.classPosition === null) continue;
    const places = relation === "ahead" ? player.classPosition! - entry.classPosition : entry.classPosition - player.classPosition!;
    const nearestPlaces = nearest === null ? Infinity : Math.abs(nearest.classPosition! - player.classPosition!);
    if (places > 0 && places < nearestPlaces) nearest = entry;
  }
  return nearest;
}

/** The nearest car on track can be known from telemetry alone, without a place on the board. */
function foundOnBoard({ onTrack }: RaceField, player: RaceCar, car: RaceCar): CarLookup {
  if (car.id === onTrack?.ahead?.id) return { status: "ok", car, relation: "ahead" };
  return car.id === onTrack?.behind?.id ? { status: "ok", car, relation: "behind" } : foundCar(player, car);
}

/** Null when neither the track nor the positions tell which car is in front. */
export function relationOf(player: RaceCar, car: RaceCar): CarRelation | null {
  if (car.board) return car.board.side;
  if (car.trackGapS !== null) return car.trackGapS > 0 ? "ahead" : "behind";
  return car.position === null && car.classPosition === null ? null : relationTo(player, car);
}

const foundCar = (player: RaceCar, car: RaceCar): CarLookup => ({ status: "ok", car, relation: relationOf(player, car) ?? "behind" });

function carInPlace(classmates: readonly RaceCar[], player: RaceCar, place: number): CarLookup {
  if (place === player.classPosition) return unavailable(place === 1 ? "The player is leading the class." : "That is the player's own position.");
  const found = classmates.find(({ classPosition }) => classPosition === place);
  return found ? foundCar(player, found) : unavailable(`No car is in position ${place} in class.`);
}

/** The number in `p4`, `position 4` or `4`. */
function positionNumber(wanted: string): number | null {
  const match = /^(?:p|position) ?(\d+)$|^(\d+)$/.exec(wanted);
  return match ? Number(match[1] ?? match[2]) : null;
}

/** The number in `car 13`, `number 13` or `13`. */
function carByNumber(cars: readonly RaceCar[], wanted: string): RaceCar | null {
  const match = /^(?:car |number |car number )?(\d+)$/.exec(wanted);
  return match ? cars.find(({ number, isPlayer }) => !isPlayer && number !== null && Number(number) === Number(match[1])) ?? null : null;
}

/** Null when the words name no place in class. */
function carByPlace(cars: readonly RaceCar[], player: RaceCar, wanted: string): CarLookup | null {
  const position = positionNumber(wanted);
  if (position === null && wanted !== "next" && wanted !== "behind" && wanted !== "leader") return null;
  if (player.classPosition === null) return unavailable("The player's position in class is not known.");
  const classmates = cars.filter(({ classId }) => classId === player.classId);
  if (position !== null) return carInPlace(classmates, player, position);
  if (wanted === "leader") return carInPlace(classmates, player, 1);
  const neighbour = classNeighbour(classmates, player, wanted === "next" ? "ahead" : "behind");
  if (neighbour) return foundCar(player, neighbour);
  return unavailable(wanted === "next" ? "The player is leading the class." : "No car is behind the player in class.");
}

function carByName(cars: readonly RaceCar[], player: RaceCar, target: string): CarLookup {
  const rivals = cars.filter(({ isPlayer }) => !isPlayer);
  const matches = matchLabels(target, rivals, (entry) => entry.name === null ? [] : [entry.name, describeCar(entry)]);
  if (matches.length === 1) return foundCar(player, matches[0]!);
  return matches.length > 1 ? { status: "ambiguous", options: matches.map(describeCar) } : unavailable("No car in the session has that name.");
}

function nearestOnTrack({ cars, onTrack }: RaceField, relation: CarRelation): RaceCar | null {
  if (onTrack?.[relation]) return onTrack[relation];
  const gapOn = ({ trackGapS }: RaceCar): number => trackGapS !== null && trackGapS > 0 === (relation === "ahead") ? Math.abs(trackGapS) : Infinity;
  return cars.reduce<RaceCar | null>((best, entry) => gapOn(entry) < (best ? gapOn(best) : Infinity) ? entry : best, null);
}

function discussedCar(field: RaceField, player: RaceCar, carId: string): CarLookup {
  const discussed = field.cars.find(({ id }) => id === carId);
  if (discussed) return foundOnBoard(field, player, discussed);
  return unavailable(field.standings ? "That car is no longer shown on the in-game standings." : "That car is no longer in the session.");
}

const NEIGHBOUR_RELATIONS: ReadonlyMap<string, CarRelation> = new Map([["next", "ahead"], ["behind", "behind"]]);

/** Without the standings there are no places: cars are found by their order on track, number or name. */
function carOnTrack(field: RaceField, player: RaceCar, target: string, wanted: string): CarLookup {
  const relation = NEIGHBOUR_RELATIONS.get(wanted);
  if (relation) {
    const nearest = nearestOnTrack(field, relation);
    return nearest ? { status: "ok", car: nearest, relation } : unavailable(`No car is known to be ${relation} on track right now.`);
  }
  const numbered = carByNumber(field.cars, wanted);
  if (numbered) return foundOnBoard(field, player, numbered);
  if (wanted === "leader" || positionNumber(wanted) !== null) return unavailable("Race positions of other cars are not known right now, and no car has that number. Cars can be found by car number or by their order on track.");
  return carByName(field.cars, player, target);
}

/** The car one place ahead of or behind the player in the race; false for traffic that only drives between them on track. */
export function isRaceNeighbour({ player }: RaceField, { position, board }: RaceCar, relation: CarRelation): boolean {
  if (!player || player.position === null || position === null || board?.offLap === true || (board && board.side !== relation)) return false;
  return position === player.position + (relation === "ahead" ? -1 : 1);
}

/** The gap is only the distance on track: the car is on another lap or not next to the player in the race. */
export function isOnlyOnTrack(field: RaceField, target: RaceCar, gapS: number | null): boolean {
  return gapS !== null && !isRaceNeighbour(field, target, "ahead") && !isRaceNeighbour(field, target, "behind");
}

function boardNeighbour(field: RaceField, player: RaceCar, relation: CarRelation): CarLookup {
  const { cars, onTrack } = field;
  const rival = cars.find((entry) => isRaceNeighbour(field, entry, relation) && (!onTrack || signedGapS(field, entry) !== null));
  if (rival) return foundCar(player, rival);
  if (onTrack) {
    const nearest = onTrack[relation] ?? cars
      .filter(({ board }) => board?.side === relation && board.gapS !== null)
      .reduce<RaceCar | null>((best, entry) => !best || Math.abs(entry.board!.gapS!) < Math.abs(best.board!.gapS!) ? entry : best, null);
    if (nearest) return { status: "ok", car: nearest, relation };
  }
  if (relation === "ahead" && player.position === 1) return unavailable("No car is ahead: the player is leading the race.");
  return unavailable(`The in-game standings show no car directly ${relation === "ahead" ? "ahead of" : "behind"} the player with a readable gap.`);
}

function carInBoardPlace(field: RaceField, player: RaceCar, place: number): CarLookup {
  if (place === player.position) return unavailable(place === 1 ? "The player is leading the race." : "That is the player's own position.");
  const found = field.cars.find((entry) => entry.position === place && !entry.isPlayer);
  return found ? foundOnBoard(field, player, found) : unavailable(`Position ${place} is not shown on the in-game standings.`);
}

function carOnBoard(field: RaceField, player: RaceCar, target: string, wanted: string): CarLookup {
  const { cars } = field;
  const relation = NEIGHBOUR_RELATIONS.get(wanted);
  if (relation) return boardNeighbour(field, player, relation);
  const place = wanted === "leader" ? 1 : positionNumber(wanted);
  const inPlace = place === null ? null : carInBoardPlace(field, player, place);
  if (inPlace?.status === "ok") return inPlace;
  const numbered = place === player.position ? null : carByNumber(cars, wanted);
  if (numbered) return foundOnBoard(field, player, numbered);
  return inPlace ?? carByName(cars, player, target);
}

/** Finds the car a question is about: `next`, `behind`, `leader`, `last-discussed`, a position in class or a driver name. */
export function resolveCar(field: RaceField, target: string, lastDiscussedCarId: string | null = null): CarLookup {
  const { player, cars } = field;
  if (!player) return unavailable("The game does not report the other cars.");
  const wanted = normaliseLabel(target);
  if (wanted === "last discussed") return lastDiscussedCarId === null ? resolveCar(field, "next") : discussedCar(field, player, lastDiscussedCarId);
  if (field.standings) return carOnBoard(field, player, target, wanted);
  if (field.onTrack) return carOnTrack(field, player, target, wanted);
  const relation = field.isRace === false ? NEIGHBOUR_RELATIONS.get(wanted) : undefined;
  const nearest = relation && nearestOnTrack(field, relation);
  if (nearest) return foundCar(player, nearest);
  return carByPlace(cars, player, wanted) ?? carByName(cars, player, target);
}

interface LapInterval {
  caution: boolean;
  playerPitted: boolean;
  pittedCars: Set<string>;
}

/** Gaps to every car at the player's last start/finish crossings. */
export class GapLapHistory {
  private kept: GapCrossing[] = [];
  private reports: LapReport[] = [];
  private readonly invalidLaps = new Map<string, Set<number>>();
  private interval: LapInterval = { caution: false, playerPitted: false, pittedCars: new Set() };
  private lastLap: number | null = null;
  private lastSampleMs = 0;

  reset(): void {
    this.kept = [];
    this.reports = [];
    this.invalidLaps.clear();
    this.lastLap = null;
    this.lastSampleMs = 0;
    this.interval = { caution: false, playerPitted: false, pittedCars: new Set() };
  }

  get crossings(): readonly GapCrossing[] {
    return this.kept;
  }

  /** Returns the crossing when this packet starts a new lap. Between crossings the cars are only read twice a second. */
  observe(packet: TelemetryPacket, native?: NativeValues, trend: LiveGapTrendData | null = null): GapCrossing | null {
    if (packet.IsRaceOn === 0) return null;
    const endedLap = this.lastLap;
    const lap = packet.LapNumber;
    const isCrossing = endedLap !== null && lap > endedLap;
    if (endedLap !== null && lap < endedLap) this.rewindTo(lap);
    if (!isCrossing && endedLap === lap && Math.abs(packet.TimestampMS - this.lastSampleMs) < SAMPLE_INTERVAL_MS) return null;
    this.lastLap = lap;
    this.lastSampleMs = packet.TimestampMS;

    const field = readRaceField(packet, native, trend);
    this.sample(field);
    if (!isCrossing) return null;

    const gaps = new Map<string, number>();
    for (const entry of field.cars) {
      const gap = entry.isPlayer || isLapped(field, entry) ? null : signedGapS(field, entry);
      if (gap !== null) gaps.set(entry.id, gap);
    }
    // Several laps can pass unseen while telemetry is paused; the crossing then ends the latest of them.
    const crossing: GapCrossing = { lap: lap - 1, field, gaps, ...this.interval };
    appendWithCap(this.kept, crossing, CROSSINGS_KEPT);
    this.interval = { caution: false, playerPitted: false, pittedCars: new Set() };
    this.sample(field);
    this.forgetOldLaps();
    return crossing;
  }

  /** The lap detector confirmed a lap; it may come before or after the crossing. */
  onLapReport(report: LapReport): void {
    this.reports = this.reports.filter(({ lap }) => lap !== report.lap);
    appendWithCap(this.reports, report, CROSSINGS_KEPT + 1);
  }

  private sample(field: RaceField): void {
    const { interval } = this;
    interval.caution ||= field.caution === true;
    interval.playerPitted ||= field.playerInPit === true;
    for (const entry of field.cars) {
      if (entry.inPit) interval.pittedCars.add(entry.id);
      if (entry.lastLapValid !== false || entry.lapsComplete === null) continue;
      const laps = this.invalidLaps.get(entry.id);
      if (laps) laps.add(entry.lapsComplete);
      else this.invalidLaps.set(entry.id, new Set([entry.lapsComplete]));
    }
  }

  /** A flashback or restart takes back the laps after it. */
  private rewindTo(lap: number): void {
    this.kept = this.kept.filter((crossing) => crossing.lap < lap);
    this.reports = this.reports.filter((report) => report.lap < lap);
    for (const laps of this.invalidLaps.values()) for (const invalid of laps) if (invalid >= lap) laps.delete(invalid);
  }

  private forgetOldLaps(): void {
    const oldest = this.kept[0]!.lap;
    for (const [id, laps] of this.invalidLaps) {
      for (const invalid of laps) if (invalid < oldest) laps.delete(invalid);
      if (laps.size === 0) this.invalidLaps.delete(id);
    }
  }

  private isCleanLap(crossing: GapCrossing, carId: string): boolean {
    if (crossing.caution || crossing.playerPitted || crossing.pittedCars.has(carId)) return false;
    if (this.invalidLaps.get(carId)?.has(crossing.lap)) return false;
    const report = this.reports.find(({ lap }) => lap === crossing.lap);
    if (!report?.isValid) return false;
    return report.classification === null || (report.classification !== "caution" && PIT_CLASSIFICATIONS[report.classification] !== true);
  }

  /** Seconds the gap shrank over each usable lap, oldest first. */
  changes(carId: string, relation: CarRelation): number[] {
    const direction = relation === "ahead" ? 1 : -1;
    const changes: number[] = [];
    for (let index = 1; index < this.kept.length; index++) {
      const previous = this.kept[index - 1]!;
      const current = this.kept[index]!;
      const before = previous.gaps.get(carId);
      const after = current.gaps.get(carId);
      if (before === undefined || after === undefined || current.lap !== previous.lap + 1 || !this.isCleanLap(current, carId)) continue;
      changes.push(direction * (before - after));
    }
    return changes;
  }

  /** Gap and catch estimate for a resolved car, or the best-lap difference outside races. */
  report(field: RaceField, target: RaceCar, relation: CarRelation, race: Pick<CatchInput, "totalLaps" | "plan">): GapReport {
    if (field.isRace === null && !field.onTrack) return { gapS: null, bestLapDeltaS: null, catch: null, limitations: ["The game does not say what type of session this is."] };
    if (field.isRace === false) {
      const own = field.player?.bestLapS ?? null;
      return { gapS: null, bestLapDeltaS: own === null || target.bestLapS === null ? null : target.bestLapS - own, catch: null, limitations: target.trackGapS === null ? [NO_TRACK_GAP] : [] };
    }
    if (target.board?.didNotFinish) return { gapS: null, bestLapDeltaS: null, catch: null, limitations: ["This car is out of the race (DNF), so it has no gap and is not a rival."] };
    const signed = signedGapS(field, target);
    const gapS = signed === null ? null : Math.abs(signed);
    const estimate = estimateCatch({
      gapS,
      changes: this.changes(target.id, relation),
      targetInPit: target.inPit === true,
      lapped: isLapped(field, target),
      currentLap: raceLap({ gameId: field.gameId, LapNumber: field.lap }),
      ...race,
    });
    return { gapS, bestLapDeltaS: null, catch: estimate, limitations: gapLimitations(field, target, gapS) };
  }
}

/** Why laps that a catch estimate should leave out may still be in it. */
function lapLimitations({ caution, playerInPit }: RaceField, { inPit, lastLapValid }: RaceCar): string[] {
  const limitations: string[] = [];
  if (caution === null) limitations.push("The game does not report cautions, so laps under caution may be included.");
  if (playerInPit === null || inPit === null) limitations.push("The game does not report every pit visit, so laps with a stop may be included.");
  if (lastLapValid === null) limitations.push("The game does not report whether this car's laps were valid.");
  return limitations;
}

const NO_TRACK_GAP = "The gap on track is not known: one of the two cars is in the pits, no lap time is known yet, or the game does not say where the cars are.";

const missingGap = ({ gameId }: RaceField): string => gameId === "acc"
  ? "ACC reports gaps only to the cars directly ahead and behind, and only cars of the same class are used."
  : "The game reports no gap to this car right now.";

function gapLimitations(field: RaceField, target: RaceCar, gapS: number | null): string[] {
  const limitations: string[] = [];
  if (target.board?.gapS != null) limitations.push("Gaps are read from the screen, to a tenth of a second.");
  if (gapS === null) limitations.push(missingGap(field));
  if (field.onTrack && target.position === null) limitations.push("The gap is on track. This car's race position is not known right now, so it may be a lap ahead or behind.");
  if (field.standings && target.position !== null && isOnlyOnTrack(field, target, gapS)) limitations.push("This car is traffic, not a rival for position: the gap is on track, not in the race.");
  return [...limitations, ...lapLimitations(field, target)];
}
