import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { BEEP_FULL_RANGE_SPEED_MPS, DEFAULT_RADAR_SENSITIVITY, RADAR_MAX_CARS, beepFarM, radarRangeM, type LiveRadarCar, type LiveRadarData, type RadarSideCount } from "@raceiq/shared/telemetry/live/radar";
import { canonicalYaw, toVehicleOffset, yawRightOf } from "@raceiq/shared/telemetry/world-frame";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { SpotterObservationV1 } from "./race-events/contracts";
import { SPOTTER_IDLE, SPOTTER_RESET, SpotterObserver, type SpotterObserverOptions } from "./race-events/spotter-observer";
import { CAUTION_SEMANTIC_IDS, isCautionStatus, isFormationPhase, isPitStatus } from "./race-events/status";
import { syncSlotIndex } from "./slot-index";

const RADAR_PLAYER_WIDTH_M = 1.8;
const RADAR_PLAYER_LENGTH_M = 4.8;
const MIN_HEADING_STEP_M = 0.5;
const TELEPORT_M = 100;
const BEHIND_EXTRA_LENGTH_M = 0.4;
const MAX_SPEED_DELTA_MPS = 20;
const CLOSE_LATERAL_M = 1;
const MAX_COMPETITORS = 64;
const MAX_LEVEL_HEIGHT_M = 3;
const POSITION_GAMES: Record<string, true> = { acc: true, "f1-2025": true, "ac-evo": true, lmu: true };

interface ProximityRadarResult {
  radar: LiveRadarData | null;
  spotter: SpotterObservationV1 | null;
}

export const semanticFrameTimeMs = (frame: LiveResolvedSemanticFrame): number => {
  const timestamp = frame.observedAt;
  return "milliseconds" in timestamp ? timestamp.milliseconds : Number(timestamp.nanoseconds / 1_000_000n);
};

/** Le Mans Ultimate qualifying runs without radar, beeps or spotter. */
export const isProximityMuted = (packet: TelemetryPacket): boolean => packet.gameId === "lmu" && packet.lmu?.sessionType?.startsWith("qualifying") === true;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const player = { lengthM: RADAR_PLAYER_LENGTH_M, widthM: RADAR_PLAYER_WIDTH_M };

const waiting = (source: LiveRadarData["source"], sensitivity: number): LiveRadarData => ({ version: 1, source, state: "waiting", rangeM: radarRangeM(sensitivity), player, beepFarM: beepFarM(BEEP_FULL_RANGE_SPEED_MPS, sensitivity), cars: [], left: 0, right: 0 });

type PlanarHeading = { x: number; z: number };
interface MotionHeading { anchor: PlanarHeading | null; heading: PlanarHeading | null }

const newMotionHeading = (): MotionHeading => ({ anchor: null, heading: null });

function advanceMotionHeading(track: MotionHeading, x: number, z: number): void {
  const anchor = track.anchor;
  if (!anchor) {
    track.anchor = { x, z };
    return;
  }
  const dx = x - anchor.x;
  const dz = z - anchor.z;
  const distance = Math.hypot(dx, dz);
  if (distance < MIN_HEADING_STEP_M) return;
  track.anchor = { x, z };
  track.heading = distance > TELEPORT_M ? null : { x: dx / distance, z: dz / distance };
}

/** Clockwise angle of a car's travel from `reference` (towards the reference driver's right), in (-π, π]. */
function headingFromMotion(motion: MotionHeading | undefined, reference: PlanarHeading): number | null {
  if (!motion?.heading) return null;
  const { forwardM, rightM } = toVehicleOffset(motion.heading.x, motion.heading.z, reference);
  return Math.atan2(rightM, forwardM);
}

type RadarCandidate = LiveRadarCar & { distance: number };
interface TrackerOpponent { id: string; x: number; z: number; speedMps?: number }
type Column = readonly unknown[] | undefined;

/** One frame's competitor columns, matched by row, and what the radar finds in them. */
interface CompetitorColumns {
  readonly count: number;
  readonly indexes: readonly number[];
  readonly connected: Column;
  readonly positionsX: readonly unknown[];
  readonly positionsY: Column;
  readonly positionsZ: readonly unknown[];
  readonly speeds: Column;
  readonly yaws: Column;
  readonly paceCars: Column;
  readonly pits: Column;
  readonly playerRow: number;
  readonly playerX: number;
  readonly playerZ: number;
  readonly playerY: unknown;
  readonly playerSpeed: number | undefined;
  readonly cars: RadarCandidate[];
  readonly trackerOpponents: TrackerOpponent[];
  leftAlongside: number;
  rightAlongside: number;
}

function isRoster(indexes: readonly unknown[], count: number): indexes is readonly number[] {
  return count > 0 && count <= MAX_COMPETITORS && indexes.length === count &&
    indexes.every((index) => finite(index) && Number.isInteger(index) && index >= 0) && new Set(indexes).size === count;
}

const columnFits = (count: number, column: Column): boolean => column === undefined || column.length === count;
const columnsFit = (count: number, positionsZ: Column, connected: Column, speeds: Column, yaws: Column, paceCars: Column, pits: Column): boolean =>
  columnFits(count, positionsZ) && columnFits(count, connected) && columnFits(count, speeds) && columnFits(count, yaws) && columnFits(count, paceCars) && columnFits(count, pits);
/** Games without the column report only connected cars. */
const isConnected = (connected: Column, row: number): boolean => !connected || connected[row] === true;
const hasConnectedRow = (connected: Column, row: number): boolean => row >= 0 && isConnected(connected, row);
const isRival = ({ connected, paceCars, playerRow }: CompetitorColumns, row: number): boolean =>
  row !== playerRow && isConnected(connected, row) && paceCars?.[row] !== true;

/** False for a car on another level, or too fast or slow relative to the player to be racing alongside. */
function isComparable({ positionsY, playerY, speeds, playerSpeed }: CompetitorColumns, row: number): boolean {
  const y = positionsY?.[row];
  if (finite(y) && finite(playerY) && Math.abs(y - playerY) > MAX_LEVEL_HEIGHT_M) return false;
  if (!speeds) return true;
  const speed = speeds[row];
  return finite(speed) && (playerSpeed === undefined || Math.abs(speed - playerSpeed) <= MAX_SPEED_DELTA_MPS);
}

function alongsideLevel(forwardM: number, rightM: number): LiveRadarCar["alongside"] {
  const lateralM = Math.abs(rightM);
  const beside = rightM !== 0 && lateralM <= RADAR_PLAYER_WIDTH_M * 3 &&
    (forwardM >= 0 ? forwardM < RADAR_PLAYER_LENGTH_M : -forwardM < RADAR_PLAYER_LENGTH_M + BEHIND_EXTRA_LENGTH_M);
  if (!beside) return "none";
  return lateralM < CLOSE_LATERAL_M ? "close" : "near";
}

function countAlongside(competitors: CompetitorColumns, rightM: number): void {
  if (rightM < 0) competitors.leftAlongside += 1;
  else competitors.rightAlongside += 1;
}

function trackForSpotter({ speeds, pits, trackerOpponents }: CompetitorColumns, row: number, id: string, forwardM: number, rightM: number): void {
  if (isPitStatus(pits?.[row])) return;
  const speed = speeds?.[row];
  trackerOpponents.push({ id, x: -rightM, z: -forwardM, ...(finite(speed) ? { speedMps: speed } : {}) });
}

const isOutOfRange = (forwardM: number, rightM: number, rangeM: number): boolean => Math.abs(forwardM) > rangeM || Math.abs(rightM) > rangeM;

const withReset = (observation: SpotterObservationV1, reset: boolean): SpotterObservationV1 =>
  reset && !observation.reset ? { ...observation, reset: true } : observation;

export class ProximityRadar {
  private readonly spotter: SpotterObserver;
  private slots = new Map<string, number>();
  private slotIds: readonly string[] | null = null;
  private streamKey = "";
  private timelineEpoch = 0;
  private playerMotion = newMotionHeading();
  private readonly opponentMotion = new Map<number, MotionHeading>();

  constructor(spotterOptions: SpotterObserverOptions = {}) {
    this.spotter = new SpotterObserver(spotterOptions);
  }
  private readonly knownCars = new Set<number>();

  reset(): void {
    this.playerMotion = newMotionHeading();
    this.opponentMotion.clear();
    this.knownCars.clear();
  }

  feed(frame: LiveResolvedSemanticFrame, sessionTimeMs: number, sensitivity = DEFAULT_RADAR_SENSITIVITY, muted = false): ProximityRadarResult {
    const key = `${frame.simulator}/${frame.sessionId ?? "none"}/${frame.streamId}`;
    if (key !== this.streamKey) {
      this.reset();
      this.streamKey = key;
      this.timelineEpoch += 1;
    }
    if (muted) {
      this.reset();
      return { radar: waiting(frame.simulator === "iracing" ? "native-side" : "positions", sensitivity), spotter: SPOTTER_RESET };
    }
    syncSlotIndex(this.slots, this.slotIds, frame.ids);
    this.slotIds = frame.ids;
    if (frame.simulator === "iracing") return this.feedNative(frame, sessionTimeMs, sensitivity);
    if (POSITION_GAMES[frame.simulator]) return this.feedPositions(frame, sessionTimeMs, sensitivity);
    return { radar: null, spotter: null };
  }

  private fresh(frame: LiveResolvedSemanticFrame, id: string): unknown {
    const index = this.slots.get(id);
    const value = index === undefined ? undefined : frame.values[index];
    return value?.state === "ok" && value.freshness === "fresh" ? value.value : undefined;
  }

  private array(frame: LiveResolvedSemanticFrame, id: string): readonly unknown[] | undefined {
    const value = this.fresh(frame, id);
    return Array.isArray(value) ? value : undefined;
  }

  private cautionContext(frame: LiveResolvedSemanticFrame): boolean {
    return CAUTION_SEMANTIC_IDS.some((id) => isCautionStatus(id, this.fresh(frame, id)));
  }

  private pitContext(frame: LiveResolvedSemanticFrame): boolean {
    return isPitStatus(this.fresh(frame, "race.on-pit-road")) || isPitStatus(this.fresh(frame, "race.pit-status"));
  }

  private feedNative(frame: LiveResolvedSemanticFrame, sessionTimeMs: number, sensitivity: number): ProximityRadarResult {
    const carLeftRight = this.fresh(frame, "identity.car-left-right");
    if (!finite(carLeftRight)) return { radar: waiting("native-side", sensitivity), spotter: SPOTTER_RESET };
    const phase = this.fresh(frame, "session.session-state");
    const speed = this.fresh(frame, "motion.speed");
    const spotter = this.spotter.observeNative({
      sessionId: String(frame.sessionId ?? ""),
      timelineEpoch: this.timelineEpoch,
      sourceSequence: frame.sequence,
      sessionTimeMs,
      carLeftRight,
      playerSpeedMps: finite(speed) ? speed : undefined,
      formationLap: isFormationPhase(frame.simulator, phase),
      pitContext: this.pitContext(frame),
      cautionContext: this.cautionContext(frame),
    });
    const counts: Record<number, readonly [RadarSideCount, RadarSideCount]> = { 1: [0, 0], 2: [1, 0], 3: [0, 1], 4: [1, 1], 5: [2, 0], 6: [0, 2] };
    const pair = counts[carLeftRight];
    const radar: LiveRadarData = pair
      ? { version: 1, source: "native-side", state: "live", rangeM: radarRangeM(sensitivity), player, beepFarM: beepFarM(BEEP_FULL_RANGE_SPEED_MPS, sensitivity), cars: [], left: pair[0], right: pair[1] }
      : waiting("native-side", sensitivity);
    return { radar, spotter };
  }

  private feedPositions(frame: LiveResolvedSemanticFrame, sessionTimeMs: number, sensitivity: number): ProximityRadarResult {
    if (frame.opponentSource && frame.opponentSource.state !== "available") {
      this.playerMotion = newMotionHeading();
      this.opponentMotion.clear();
      return this.withoutPositions(sensitivity);
    }
    const competitors = this.readCompetitors(frame);
    if (!competitors) return this.withoutPositions(sensitivity);
    const spotterReset = this.replaceKnownCars(competitors);
    advanceMotionHeading(this.playerMotion, competitors.playerX, competitors.playerZ);
    this.advanceOpponentMotion(competitors);
    const heading = this.playerMotion.heading;
    if (!heading) return { radar: waiting("positions", sensitivity), spotter: withReset(SPOTTER_IDLE, spotterReset) };

    const rangeM = radarRangeM(sensitivity);
    for (let row = 0; row < competitors.count; row += 1) {
      if (isRival(competitors, row)) this.measureOpponent(frame.simulator, competitors, row, heading, rangeM);
    }
    const { cars, playerSpeed } = competitors;
    cars.sort((a, b) => a.distance - b.distance);
    const observed = this.runSpotter(frame, sessionTimeMs, playerSpeed, competitors.trackerOpponents);
    const radar: LiveRadarData = {
      version: 1, source: "positions", state: "live", rangeM, player,
      beepFarM: beepFarM(playerSpeed ?? BEEP_FULL_RANGE_SPEED_MPS, sensitivity),
      cars: cars.slice(0, RADAR_MAX_CARS).map(({ distance: _distance, ...car }) => car),
      left: Math.min(2, competitors.leftAlongside) as RadarSideCount, right: Math.min(2, competitors.rightAlongside) as RadarSideCount,
    };
    return { radar, spotter: withReset(observed, spotterReset) };
  }

  private withoutPositions(sensitivity: number): ProximityRadarResult {
    this.knownCars.clear();
    return { radar: waiting("positions", sensitivity), spotter: SPOTTER_RESET };
  }

  /** The frame's competitor columns, or null when they cannot be matched up row by row. */
  private readCompetitors(frame: LiveResolvedSemanticFrame): CompetitorColumns | null {
    const positionsX = this.array(frame, "motion.competitor.position-x");
    const positionsZ = this.array(frame, "motion.competitor.position-z");
    if (!positionsX || !positionsZ) return null;
    const count = positionsX.length;
    const indexes = this.array(frame, "race.competitor.car-index") ?? Array.from({ length: count }, (_, i) => i);
    const connected = this.array(frame, "race.competitor.connected");
    const speeds = this.array(frame, "motion.competitor.speed");
    const yaws = this.array(frame, "motion.competitor.yaw");
    const paceCars = this.array(frame, "race.competitor.is-pace-car");
    const pits = this.array(frame, "race.competitor.pit-status");
    if (!isRoster(indexes, count) || !columnsFit(count, positionsZ, connected, speeds, yaws, paceCars, pits)) return null;
    const playerRow = indexes.indexOf(this.fresh(frame, "identity.player-car-index") as number);
    if (!hasConnectedRow(connected, playerRow)) return null;
    const playerX = positionsX[playerRow];
    const playerZ = positionsZ[playerRow];
    if (!finite(playerX) || !finite(playerZ)) return null;
    const positionsY = this.heights(frame, count);
    return {
      count, indexes, connected, positionsX, positionsY, positionsZ, speeds, yaws, paceCars, pits,
      playerRow, playerX, playerZ,
      playerY: this.playerHeight(frame, positionsY, playerRow),
      playerSpeed: this.playerSpeed(frame, speeds, playerRow),
      cars: [], trackerOpponents: [], leftAlongside: 0, rightAlongside: 0,
    };
  }

  /** Heights are optional: a column that does not match the roster is ignored. */
  private heights(frame: LiveResolvedSemanticFrame, count: number): Column {
    const heights = this.array(frame, "motion.competitor.position-y");
    return heights?.length === count ? heights : undefined;
  }

  private playerHeight(frame: LiveResolvedSemanticFrame, positionsY: Column, playerRow: number): unknown {
    const height = positionsY?.[playerRow];
    return finite(height) ? height : this.fresh(frame, "motion.position-y");
  }

  private playerSpeed(frame: LiveResolvedSemanticFrame, speeds: Column, playerRow: number): number | undefined {
    const speed = this.fresh(frame, "motion.speed");
    if (finite(speed)) return speed;
    const rowSpeed = speeds?.[playerRow];
    return finite(rowSpeed) ? rowSpeed : undefined;
  }

  /** Returns true when a car known from the previous frame has gone. */
  private replaceKnownCars({ count, indexes, connected, playerRow }: CompetitorColumns): boolean {
    for (let row = 0; row < count; row += 1) {
      if (isConnected(connected, row)) this.knownCars.delete(indexes[row]);
    }
    const carsLeft = this.knownCars.size > 0;
    this.knownCars.clear();
    for (let row = 0; row < count; row += 1) {
      if (row !== playerRow && isConnected(connected, row)) this.knownCars.add(indexes[row]);
    }
    return carsLeft;
  }

  /** Follows the cars whose yaw the game does not report, so their heading can come from their motion. */
  private advanceOpponentMotion({ count, indexes, positionsX, positionsZ, yaws, playerRow }: CompetitorColumns): void {
    if (yaws && !yaws.some((yaw) => !finite(yaw))) return;
    for (let row = 0; row < count; row += 1) {
      const x = positionsX[row];
      const z = positionsZ[row];
      if (row === playerRow || finite(yaws?.[row]) || !finite(x) || !finite(z)) continue;
      this.followOpponent(indexes[row], x, z);
    }
  }

  private followOpponent(carIndex: number, x: number, z: number): void {
    let motion = this.opponentMotion.get(carIndex);
    if (!motion) this.opponentMotion.set(carIndex, motion = newMotionHeading());
    advanceMotionHeading(motion, x, z);
  }

  private measureOpponent(simulator: LiveResolvedSemanticFrame["simulator"], competitors: CompetitorColumns, row: number, heading: PlanarHeading, rangeM: number): void {
    const x = competitors.positionsX[row];
    const z = competitors.positionsZ[row];
    if (!finite(x) || !finite(z) || !isComparable(competitors, row)) return;
    const { forwardM, rightM } = toVehicleOffset(x - competitors.playerX, z - competitors.playerZ, heading);
    const alongside = alongsideLevel(forwardM, rightM);
    if (alongside !== "none") countAlongside(competitors, rightM);
    const id = String(competitors.indexes[row]);
    trackForSpotter(competitors, row, id, forwardM, rightM);
    if (isOutOfRange(forwardM, rightM, rangeM)) return;
    competitors.cars.push({
      id, forwardM, rightM,
      headingRad: this.opponentHeading(simulator, competitors, row, heading),
      alongside,
      distance: Math.hypot(forwardM, rightM),
    });
  }

  private opponentHeading(simulator: LiveResolvedSemanticFrame["simulator"], { indexes, yaws, playerRow }: CompetitorColumns, row: number, heading: PlanarHeading): number | null {
    const yaw = yaws?.[row];
    const playerYaw = yaws?.[playerRow];
    return finite(yaw) && finite(playerYaw)
      ? yawRightOf(canonicalYaw(simulator, yaw), canonicalYaw(simulator, playerYaw))
      : headingFromMotion(this.opponentMotion.get(indexes[row]), heading);
  }

  private runSpotter(frame: LiveResolvedSemanticFrame, sessionTimeMs: number, playerSpeed: number | undefined, opponents: TrackerOpponent[]): SpotterObservationV1 {
    const phase = this.fresh(frame, "session.session-state");
    const formationLap = frame.simulator === "acc" ? phase !== 5 : isFormationPhase(frame.simulator, phase);
    return this.spotter.observe({
      sessionId: String(frame.sessionId ?? ""),
      timelineEpoch: this.timelineEpoch,
      sourceSequence: frame.sequence,
      sessionTimeMs,
      player: { x: 0, z: 0, rotationRad: 0, speedMps: playerSpeed ?? Number.NaN, widthM: RADAR_PLAYER_WIDTH_M, lengthM: RADAR_PLAYER_LENGTH_M },
      opponents,
      pitContext: this.pitContext(frame),
      formationLap,
      cautionContext: this.cautionContext(frame),
    });
  }
}
