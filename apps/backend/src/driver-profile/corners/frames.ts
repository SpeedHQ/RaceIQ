import { cornerPhaseRanges } from "@raceiq/analysis-core/racing/analysis/corner-phases";
import { normalisedSteer } from "@raceiq/analysis-core/racing/analysis/laps/driving-style";
import { frameDt } from "@raceiq/analysis-core/racing/analysis/laps/frame-time";
import type { Corner } from "@raceiq/backend-core/lap-analysis/corners";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

/** Phase codes are positions in this list plus one; zero is outside every turn. */
export const CORNER_PHASES = ["entry", "middle", "exit"] as const;

const FLOAT_COLUMNS = ["t_s", "dt_s", "speed_mps", "throttle", "brake", "steer", "gear", "rpm", "x", "z", "distance_m"] as const;
type FloatColumn = (typeof FLOAT_COLUMNS)[number];

/** One row per frame, ordered by lap and frame. Non-finite floats mean "not measured". */
export interface CornerFrameColumns {
  readonly rows: number;
  /** Turns `corner` points into. */
  readonly corners: readonly Pick<Corner, "index" | "label">[];
  readonly lapId: Int32Array<ArrayBuffer>;
  readonly frame: Int32Array<ArrayBuffer>;
  /** One-based; zero without sector times. */
  readonly sector: Uint8Array<ArrayBuffer>;
  /** Position in `corners`; -1 outside every turn. */
  readonly corner: Int16Array<ArrayBuffer>;
  readonly phase: Uint8Array<ArrayBuffer>;
  readonly floats: Readonly<Record<FloatColumn, Float32Array<ArrayBuffer>>>;
}

export interface CornerFrameLap {
  readonly id: number;
  readonly telemetry: TelemetryPacket[];
  readonly sectorTimes?: readonly number[] | null;
  readonly corners: readonly Corner[];
}

export function cornerFrameBuffers({ lapId, frame, sector, corner, phase, floats }: CornerFrameColumns): ArrayBuffer[] {
  return [lapId, frame, sector, corner, phase, ...Object.values(floats)].map(({ buffer }) => buffer);
}

function sectorEnds(sectorTimes: readonly number[] | null | undefined): number[] {
  if (!sectorTimes?.every((time) => Number.isFinite(time) && time > 0)) return [];
  let end = 0;
  return sectorTimes.map((time) => (end += time));
}

/** Time after the last sector end still belongs to the last sector. */
function sectorAt(seconds: number, ends: readonly number[]): number {
  if (ends.length === 0) return 0;
  const index = ends.findIndex((end) => seconds < end);
  return index < 0 ? ends.length : index + 1;
}

function writeMotion(columns: CornerFrameColumns, offset: number, lap: CornerFrameLap, gameId: GameId): void {
  const { telemetry } = lap;
  const { floats } = columns;
  const seconds = frameDt(telemetry);
  const steer = normalisedSteer(telemetry, gameId);
  const start = telemetry.find((packet) => Number.isFinite(packet.DistanceTraveled))?.DistanceTraveled ?? Number.NaN;
  const ends = sectorEnds(lap.sectorTimes);
  let elapsed = 0;
  for (const [index, packet] of telemetry.entries()) {
    const row = offset + index;
    columns.lapId[row] = lap.id;
    columns.frame[row] = index;
    columns.sector[row] = sectorAt(elapsed, ends);
    floats.t_s[row] = elapsed;
    floats.dt_s[row] = seconds[index]!;
    floats.speed_mps[row] = packet.Speed;
    floats.throttle[row] = packet.Accel / 255;
    floats.brake[row] = packet.Brake / 255;
    floats.steer[row] = steer?.[index] ?? Number.NaN;
    floats.gear[row] = packet.Gear;
    floats.rpm[row] = packet.CurrentEngineRpm;
    floats.x[row] = packet.PositionX;
    floats.z[row] = packet.PositionZ;
    floats.distance_m[row] = packet.DistanceTraveled - start;
    elapsed += seconds[index]!;
  }
}

function writeTurn(columns: CornerFrameColumns, offset: number, telemetry: readonly TelemetryPacket[], turn: Corner, position: number): void {
  const pass: number[] = [];
  for (let index = 0; index < telemetry.length; index++) {
    const distance = columns.floats.distance_m[offset + index]!;
    if (distance >= turn.distanceStart && distance < turn.distanceEnd && columns.corner[offset + index] === -1) pass.push(index);
  }
  const ranges = cornerPhaseRanges(pass.map((index) => telemetry[index]!));
  for (const [code, phase] of CORNER_PHASES.entries()) {
    for (const index of pass.slice(...ranges[phase])) {
      columns.corner[offset + index] = position;
      columns.phase[offset + index] = code + 1;
    }
  }
}

/** Labels every frame with its turn and phase. Turns that never contain a frame leave no trace. */
export function cornerFrameColumns(laps: readonly CornerFrameLap[], gameId: GameId): CornerFrameColumns {
  const rows = laps.reduce((total, lap) => total + lap.telemetry.length, 0);
  const corners: Pick<Corner, "index" | "label">[] = [];
  const positions = new Map<string, number>();
  const columns: CornerFrameColumns = {
    rows,
    corners,
    lapId: new Int32Array(rows),
    frame: new Int32Array(rows),
    sector: new Uint8Array(rows),
    corner: new Int16Array(rows).fill(-1),
    phase: new Uint8Array(rows),
    floats: Object.fromEntries(FLOAT_COLUMNS.map((name) => [name, new Float32Array(rows)])) as Record<FloatColumn, Float32Array<ArrayBuffer>>,
  };
  let offset = 0;
  for (const lap of laps) {
    writeMotion(columns, offset, lap, gameId);
    for (const turn of lap.corners) {
      const key = JSON.stringify([turn.index, turn.label]);
      let position = positions.get(key);
      if (position === undefined) {
        position = corners.push({ index: turn.index, label: turn.label }) - 1;
        positions.set(key, position);
      }
      writeTurn(columns, offset, lap.telemetry, turn, position);
    }
    offset += lap.telemetry.length;
  }
  return columns;
}
