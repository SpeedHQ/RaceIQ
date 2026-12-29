import { encodeReplayPart, type ReplayPartsResponse, type SemanticLapTelemetry } from "@raceiq/lap-replay-contracts";
import { collectReplaySamples, flagReplayMotion, measureReplayClock, replayGapSeconds, semanticFrameSource, spreadHeldDistance } from "@raceiq/lap-replay/shared/prepare-samples";
import type { GameId } from "@raceiq/shared/games/ids";
import { spyOn } from "bun:test";

/** The texts drawn on canvases since the last call. */
export function drawnTexts(): string[] {
  return drawn.splice(0);
}
const drawn: string[] = [];

/** How many times a drawing was turned since the last call. */
export function drawnTurns(): number {
  const count = turns;
  turns = 0;
  return count;
}
let turns = 0;

/** Any drawing call and any setting is accepted; only texts and turns are kept. */
function drawingContext(canvas: unknown): CanvasRenderingContext2D {
  const settings: Record<PropertyKey, unknown> = { canvas, measureText: () => ({ width: 0 }), fillText: (text: string) => { drawn.push(text); }, rotate: () => { turns += 1; } };
  return new Proxy(settings, { get: (target, name) => target[name] ?? (() => undefined) }) as never;
}

/** Stands in for the canvas and the 3D scene worker, which happy-dom does not have. Undone by `mock.restore()`. */
export function withoutGraphics(): void {
  spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) { return drawingContext(this) as never; });
  spyOn(globalThis, "Worker").mockImplementation((() => ({ postMessage() {}, terminate() {} })) as never);
  Object.assign(HTMLCanvasElement.prototype, { transferControlToOffscreen: () => ({}) });
  Object.assign(globalThis, { Path2D: class { moveTo() {} lineTo() {} rect() {} arc() {} closePath() {} addPath() {} } });
}

/** Reports every observed element as `width` pixels wide. Undone by `mock.restore()`. */
export function withLayoutWidth(width: number): void {
  spyOn(globalThis, "ResizeObserver").mockImplementation(((report: ResizeObserverCallback) => ({
    observe: (target: Element) => queueMicrotask(() => report([{ target, contentRect: { width, height: 800 } } as ResizeObserverEntry], undefined as never)),
    unobserve() {}, disconnect() {},
  })) as never);
}

/** A lap recorded at 20 frames a second, 3 m apart. `channels` adds or replaces values of one frame. */
export function recordedLap(lapId: number, gameId: GameId, channels: (frame: number) => Record<string, unknown> = () => ({}), frames = 41): SemanticLapTelemetry {
  const envelopes = Array.from({ length: frames }, (_, frame) => {
    const moment = { domain: "session", milliseconds: frame * 50 };
    const values = {
      "timing.current-lap": frame / 20, "timing.distance-traveled": frame * 3, "motion.position-x": frame * 3, "motion.position-y": 0, "motion.position-z": 10, "motion.yaw": 0,
      "motion.speed": 30 + frame, "engine.current-engine-rpm": 5000 + frame, "inputs.accel": 255, "inputs.brake": 0, "inputs.gear": 3, ...channels(frame),
    };
    return {
      sequence: frame, observedAt: moment, receivedAt: moment, simulator: gameId,
      values: Object.entries(values).map(([semanticId, value]) => ({ semanticId, value, unit: null, state: "ok", freshness: "fresh" })),
    };
  });
  return { lapId, requestedSemanticIds: envelopes[0]!.values.map(({ semanticId }) => semanticId), envelopes };
}

/** What the server answers when a page loads this lap for replay. */
export function replayRoutes({ lapId, envelopes, requestedSemanticIds }: SemanticLapTelemetry): Record<string, unknown> {
  const source = semanticFrameSource(envelopes);
  const maximumGapSeconds = replayGapSeconds(source.simulator, () => envelopes.map((_, frame) => source.observedAt(frame)));
  const samples = collectReplaySamples(source, { clock: measureReplayClock(source), maximumGapSeconds });
  spreadHeldDistance(source, samples);
  const list: ReplayPartsResponse = {
    revision: "first", frameCount: envelopes.length, requestedSemanticIds, sectorTimes: null, sectorStarts: null, maximumGapSeconds: maximumGapSeconds ?? null,
    parts: [{ firstFrame: 0, frameCount: envelopes.length, startSeconds: samples.time[0]!, endSeconds: samples.time.at(-1)! }],
  };
  const part = encodeReplayPart(0, envelopes, {
    frame: Uint32Array.from(samples.frame), time: Float64Array.from(samples.time), distance: Float64Array.from(samples.distance), run: Uint32Array.from(samples.run),
    motion: flagReplayMotion(source, samples), continuesRun: false,
  });
  return {
    [`GET /api/laps/${lapId}/replay-parts`]: list,
    [`GET /api/laps/${lapId}/replay-parts/0`]: () => new Response(part.slice()),
    [`GET /api/laps/${lapId}/replay-summary`]: { insights: [], frames: [] },
  };
}
