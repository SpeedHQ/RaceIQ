import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { ReplaySession, SemanticLapTelemetry, SpectateSegment } from "@raceiq/lap-replay-contracts";
import type { DockWidgetsInput } from "../../ui/dock-widgets/useDockWidgets";
import { createSpectateController, prepareSpectateLap } from "../../ui/spectate-replay";

initGameAdapters();

const FRAMES = 121;
const FRAME_SECONDS = 0.1;
const METRES_PER_FRAME = 5;
export const TRACK_LENGTH = (FRAMES - 1) * METRES_PER_FRAME;

export const SEGMENTS: readonly SpectateSegment[] = [
  { name: "Turn 1", type: "corner", startFrac: 0, endFrac: 0.25 },
  { name: "Back straight", type: "straight", startFrac: 0.25, endFrac: 0.5 },
  { name: "Turn 2", type: "corner", startFrac: 0.5, endFrac: 0.75 },
  { name: "Main straight", type: "straight", startFrac: 0.75, endFrac: 1 },
];

/** One value per channel and frame; every channel moves, so a widget that follows the cursor changes its text. */
function frameValues(index: number, offset: number): Record<string, unknown> {
  const braking = index % 30 < 10, wave = Math.sin(index / 7 + offset);
  return {
    "timing.current-lap": index * FRAME_SECONDS,
    "timing.distance-traveled": index * METRES_PER_FRAME,
    "motion.position-x": index * METRES_PER_FRAME,
    "motion.position-z": offset,
    "motion.speed": 40 + 10 * wave,
    "motion.acceleration-x": 6 * wave,
    "motion.acceleration-z": braking ? -9 : 3,
    "motion.angular-velocity-y": 0.1 * wave,
    "inputs.brake": braking ? 100 + index : 0,
    "inputs.accel": braking ? 0 : 100 + index,
    "inputs.steer": Math.round(60 * wave),
    "inputs.gear": 2 + Math.floor(index / 30),
    "engine.current-engine-rpm": 4000 + 20 * index,
    "engine.engine-max-rpm": 8000,
    "tires.tire-slip-ratio": [0.1 * wave, 0.02, 0.03, 0.04],
    "tire.temperature.surface.representative": [80 + index / 10, 82, 84, 86],
    "fuel.fuel": 0.5 - index / 1000,
  };
}

interface RecordedChannels {
  /** Extra channels by frame index. */
  channels?: Record<string, (index: number) => unknown>;
  omit?: readonly string[];
}
interface RecordingOptions extends RecordedChannels {
  lapId?: number;
  simulator?: GameId;
  offset?: number;
}
export function recording({ lapId = 1, simulator = "fm-2023", offset = 0, channels = {}, omit = [] }: RecordingOptions = {}): SemanticLapTelemetry {
  return {
    lapId, requestedSemanticIds: [], insights: [], detectorCoverage: [],
    envelopes: Array.from({ length: FRAMES }, (_, index) => {
      const milliseconds = Math.round(index * FRAME_SECONDS * 1000);
      const values = { ...frameValues(index, offset), ...Object.fromEntries(Object.entries(channels).map(([id, read]) => [id, read(index)])) };
      return {
        sequence: 1000 * lapId + index, simulator,
        observedAt: { domain: "session", milliseconds }, receivedAt: { domain: "session", milliseconds },
        values: Object.entries(values).filter(([id]) => !omit.includes(id)).map(([semanticId, value]) => ({ semanticId, value })),
      };
    }),
  } as SemanticLapTelemetry;
}

export function lapMeta(id: number, extra: Partial<LapMeta> = {}): LapMeta {
  return {
    id, sessionId: 7, lapNumber: id, lapTime: 12, isValid: true, classification: null, createdAt: "2026-12-01T12:00:00Z", carId: "1", trackId: "2",
    processing: { state: "ready", stage: null, error: null }, ...extra,
  } as LapMeta;
}

interface SessionOptions extends RecordedChannels {
  gameId?: GameId;
  single?: boolean;
}
/** Two recorded laps, or lap A alone when `single`. */
export function replaySession({ gameId = "fm-2023", single = false, ...options }: SessionOptions = {}): ReplaySession {
  const lap = (lapId: number, offset: number) => ({ ...prepareSpectateLap(recording({ ...options, lapId, simulator: gameId, offset })), trackLengthM: TRACK_LENGTH });
  const distance = Array.from({ length: FRAMES }, (_, index) => index * METRES_PER_FRAME);
  return {
    gameId, a: lap(1, 0), b: single ? null : lap(2, 1),
    comparison: {
      lapA: lapMeta(1), lapB: single ? null : lapMeta(2),
      ...(single ? {} : { traces: { distance, elapsedTimeA: distance.map((metres) => metres / 50), elapsedTimeB: distance.map((metres) => metres / 49) }, timeDelta: distance.map((metres) => metres / 10_000) }),
    },
  } as unknown as ReplaySession;
}

/** A session with its own playback clock, as the dock's widgets take it. */
export function replayDock(options: SessionOptions = {}): DockWidgetsInput {
  const pair = replaySession(options);
  return { pair, controller: createSpectateController(pair.a, pair.b), segments: SEGMENTS };
}
