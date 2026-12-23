import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { BEEP_FULL_RANGE_SPEED_MPS, DEFAULT_RADAR_SENSITIVITY, RADAR_MAX_CARS, beepFarM, radarRangeM, type LiveRadarCar, type LiveRadarData, type RadarSideCount } from "@raceiq/shared/telemetry/live/radar";
import { canonicalYaw, toVehicleOffset, yawRightOf } from "@raceiq/shared/telemetry/world-frame";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { SpotterObservationV1 } from "./race-events/contracts";
import { SPOTTER_IDLE, SPOTTER_RESET, SpotterObserver, type SpotterObserverOptions } from "./race-events/spotter-observer";
import { CAUTION_SEMANTIC_IDS, isCautionStatus, isFormationPhase, isPitStatus } from "./race-events/status";

export const RADAR_PLAYER_WIDTH_M = 1.8;
export const RADAR_PLAYER_LENGTH_M = 4.8;
const MIN_HEADING_STEP_M = 0.5;
const TELEPORT_M = 100;
const BEHIND_EXTRA_LENGTH_M = 0.4;
const MAX_SPEED_DELTA_MPS = 20;
const CLOSE_LATERAL_M = 1;
const MAX_COMPETITORS = 64;
const MAX_LEVEL_HEIGHT_M = 3;
const POSITION_GAMES: Record<string, true> = { acc: true, "f1-2025": true, "ac-evo": true, lmu: true };

export interface ProximityRadarResult {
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
    this.syncSlots(frame.ids);
    if (frame.simulator === "iracing") return this.feedNative(frame, sessionTimeMs, sensitivity);
    if (POSITION_GAMES[frame.simulator]) return this.feedPositions(frame, sessionTimeMs, sensitivity);
    return { radar: null, spotter: null };
  }

  private syncSlots(ids: readonly string[]): void {
    const cached = this.slotIds;
    if (cached === ids) return;
    let same = cached !== null && cached.length === ids.length;
    for (let index = 0; same && index < ids.length; index += 1) same = cached![index] === ids[index];
    this.slotIds = ids;
    if (same) return;
    this.slots.clear();
    for (let index = 0; index < ids.length; index += 1) this.slots.set(ids[index]!, index);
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
    const invalid = (): ProximityRadarResult => {
      this.knownCars.clear();
      return { radar: waiting("positions", sensitivity), spotter: SPOTTER_RESET };
    };
    if (frame.opponentSource && frame.opponentSource.state !== "available") {
      this.playerMotion = newMotionHeading();
      this.opponentMotion.clear();
      return invalid();
    }
    const playerIndex = this.fresh(frame, "identity.player-car-index");
    const positionsX = this.array(frame, "motion.competitor.position-x");
    const positionsZ = this.array(frame, "motion.competitor.position-z");
    if (!finite(playerIndex) || !positionsX || !positionsZ) return invalid();
    const count = positionsX.length;
    const indexes = this.array(frame, "race.competitor.car-index") ?? Array.from({ length: count }, (_, i) => i);
    const connected = this.array(frame, "race.competitor.connected");
    const speeds = this.array(frame, "motion.competitor.speed");
    const yaws = this.array(frame, "motion.competitor.yaw");
    const paceCars = this.array(frame, "race.competitor.is-pace-car");
    const pits = this.array(frame, "race.competitor.pit-status");
    const optional = [connected, speeds, yaws, paceCars, pits];
    const playerRow = indexes.indexOf(playerIndex);
    if (count === 0 || count > MAX_COMPETITORS || indexes.length !== count || positionsZ.length !== count ||
      optional.some((values) => values !== undefined && values.length !== count) ||
      !indexes.every((index) => finite(index) && Number.isInteger(index) && index >= 0) || new Set(indexes).size !== count ||
      playerRow < 0 || (connected && connected[playerRow] !== true)) return invalid();
    const playerX = positionsX[playerRow];
    const playerZ = positionsZ[playerRow];
    if (!finite(playerX) || !finite(playerZ)) return invalid();

    for (let i = 0; i < count; i += 1) {
      if (!connected || connected[i] === true) this.knownCars.delete(indexes[i] as number);
    }
    const spotterReset = this.knownCars.size > 0;
    this.knownCars.clear();
    for (let i = 0; i < count; i += 1) {
      if (i !== playerRow && (!connected || connected[i] === true)) this.knownCars.add(indexes[i] as number);
    }

    const heights = this.array(frame, "motion.competitor.position-y");
    const positionsY = heights?.length === count ? heights : undefined;
    const playerRowY = positionsY?.[playerRow];
    const playerY = finite(playerRowY) ? playerRowY : this.fresh(frame, "motion.position-y");

    advanceMotionHeading(this.playerMotion, playerX, playerZ);
    const heading = this.playerMotion.heading;
    if (!yaws || yaws.some((yaw) => !finite(yaw))) {
      for (let i = 0; i < count; i += 1) {
        const x = positionsX[i];
        const z = positionsZ[i];
        if (i === playerRow || finite(yaws?.[i]) || !finite(x) || !finite(z)) continue;
        const carIndex = indexes[i] as number;
        let motion = this.opponentMotion.get(carIndex);
        if (!motion) this.opponentMotion.set(carIndex, motion = newMotionHeading());
        advanceMotionHeading(motion, x, z);
      }
    }
    const playerSpeedValue = this.fresh(frame, "motion.speed");
    const playerRowSpeed = speeds?.[playerRow];
    const playerSpeed = finite(playerSpeedValue) ? playerSpeedValue : finite(playerRowSpeed) ? playerRowSpeed : undefined;
    const playerYaw = yaws?.[playerRow];

    const cars: (LiveRadarCar & { distance: number })[] = [];
    const trackerOpponents: { id: string; x: number; z: number; speedMps?: number }[] = [];
    const rangeM = radarRangeM(sensitivity);
    let leftAlongside = 0;
    let rightAlongside = 0;
    if (heading) {
      for (let i = 0; i < count; i += 1) {
        if (i === playerRow || (connected && connected[i] !== true) || paceCars?.[i] === true) continue;
        const x = positionsX[i];
        const z = positionsZ[i];
        if (!finite(x) || !finite(z)) continue;
        const y = positionsY?.[i];
        if (finite(y) && finite(playerY) && Math.abs(y - playerY) > MAX_LEVEL_HEIGHT_M) continue;
        const speed = speeds?.[i];
        if (speeds && !finite(speed)) continue;
        if (finite(speed) && playerSpeed !== undefined && Math.abs(speed - playerSpeed) > MAX_SPEED_DELTA_MPS) continue;
        const dx = x - playerX;
        const dz = z - playerZ;
        const { forwardM, rightM } = toVehicleOffset(dx, dz, heading);
        const alongside = rightM !== 0 && Math.abs(rightM) <= RADAR_PLAYER_WIDTH_M * 3 &&
          (forwardM >= 0 ? forwardM < RADAR_PLAYER_LENGTH_M : -forwardM < RADAR_PLAYER_LENGTH_M + BEHIND_EXTRA_LENGTH_M);
        if (alongside) {
          if (rightM < 0) leftAlongside += 1;
          else rightAlongside += 1;
        }
        if (!isPitStatus(pits?.[i])) trackerOpponents.push({ id: String(indexes[i]), x: -rightM, z: -forwardM, ...(finite(speed) ? { speedMps: speed } : {}) });
        if (Math.abs(forwardM) > rangeM || Math.abs(rightM) > rangeM) continue;
        const yaw = yaws?.[i];
        cars.push({
          id: String(indexes[i]),
          forwardM,
          rightM,
          headingRad: finite(yaw) && finite(playerYaw)
            ? yawRightOf(canonicalYaw(frame.simulator, yaw), canonicalYaw(frame.simulator, playerYaw))
            : headingFromMotion(this.opponentMotion.get(indexes[i] as number), heading),
          alongside: !alongside ? "none" : Math.abs(rightM) < CLOSE_LATERAL_M ? "close" : "near",
          distance: Math.hypot(forwardM, rightM),
        });
      }
    }
    cars.sort((a, b) => a.distance - b.distance);

    const observed = heading
      ? this.runSpotter(frame, sessionTimeMs, playerSpeed, trackerOpponents)
      : SPOTTER_IDLE;
    const spotter = spotterReset && !observed.reset ? { ...observed, reset: true } : observed;
    const radar: LiveRadarData = heading
      ? {
        version: 1, source: "positions", state: "live", rangeM, player,
        beepFarM: beepFarM(playerSpeed ?? BEEP_FULL_RANGE_SPEED_MPS, sensitivity),
        cars: cars.slice(0, RADAR_MAX_CARS).map(({ distance: _distance, ...car }) => car),
        left: Math.min(2, leftAlongside) as RadarSideCount, right: Math.min(2, rightAlongside) as RadarSideCount,
      }
      : waiting("positions", sensitivity);
    return { radar, spotter };
  }

  private runSpotter(frame: LiveResolvedSemanticFrame, sessionTimeMs: number, playerSpeed: number | undefined, opponents: { id: string; x: number; z: number; speedMps?: number }[]): SpotterObservationV1 {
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
