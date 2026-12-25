import { expect, test } from "bun:test";
import { createHeadingState } from "@raceiq/overlays/track-map";
import { drawLiveTrack } from "../../src/components/live-track/draw-live-track";
import type { LiveTrackSample } from "../../src/components/live-track/live-track-sample";

function createDrawingHarness() {
  const fills: { color: string; radius?: number; x?: number; y?: number }[] = [];
  const texts: string[] = [];
  let pendingRadius: number | undefined;
  let pendingArc: { x: number; y: number } | undefined;
  let fillStyle = "";
  const context = {
    strokeStyle: "",
    get fillStyle() { return fillStyle; },
    set fillStyle(value: string) { fillStyle = value; },
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: "butt" as CanvasLineCap,
    lineJoin: "miter" as CanvasLineJoin,
    clearRect() {},
    scale() {},
    setLineDash() {},
    beginPath() { pendingRadius = undefined; pendingArc = undefined; },
    moveTo() {},
    lineTo() {},
    closePath() {},
    arc(x: number, y: number, radius: number) { pendingRadius = radius; pendingArc = { x, y }; },
    fill() { fills.push({ color: fillStyle, radius: pendingRadius, ...pendingArc }); },
    stroke() {},
    save() {},
    restore() {},
    fillText(text: string) { texts.push(text); },
  } as unknown as CanvasRenderingContext2D;
  const canvas = {
    width: 0,
    height: 0,
    style: {},
    getBoundingClientRect: () => ({ width: 400, height: 300 }),
    getContext: () => context,
  } as unknown as HTMLCanvasElement;
  return { canvas, fills, texts };
}

test("colors competitor markers by risk level and leaves the player marker unnumbered", () => {
  const previousWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", { configurable: true, value: { devicePixelRatio: 1 } });
  try {
    const { canvas, fills, texts } = createDrawingHarness();
    const sample: LiveTrackSample = {
      simulator: "ac-evo",
      observedAtMs: 1000,
      playerCarIndex: 10,
      positionM: { x: 50, z: 50 },
      competitors: [
        { carIndex: 10, carNumber: "1", position: { x: 50, z: 50 } },
        { carIndex: 123, carNumber: "7", position: { x: 20, z: 20 }, riskLevel: "high" },
        { carIndex: 456, carNumber: "8", position: { x: 30, z: 30 }, riskLevel: "medium" },
        { carIndex: 789, carNumber: "9", position: { x: 40, z: 40 }, riskLevel: "low" },
        { carIndex: 321, carNumber: "10", position: { x: 60, z: 60 }, riskLevel: "clean" },
        { carIndex: 654, carNumber: "11", position: { x: 70, z: 70 } },
      ],
    };
    drawLiveTrack({
      canvasRef: { current: canvas },
      sample,
      outline: [{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 100, z: 100 }, { x: 0, z: 100 }],
      noOutline: false,
      isRecorded: true,
      pitLines: [],
      boundaries: null,
      liveTraceRef: { current: [] },
      deadReckonedPosRef: { current: null },
      lapDistRef: { current: { startDist: 0, totalDist: 0, lastLap: -1 } },
      headingRef: { current: createHeadingState() },
    });

    const markers = fills.filter((fill) => fill.radius === 8).map((fill) => fill.color);
    expect(markers).toEqual([
      "var(--risk-high)",
      "var(--risk-medium)",
      "var(--risk-low)",
      "var(--risk-clean)",
      "var(--track-competitor)",
      "var(--track-position)",
    ]);
    expect(texts).toEqual(["7", "8", "9", "10", "11"]);
  } finally {
    Object.defineProperty(globalThis, "window", { configurable: true, value: previousWindow });
  }
});

test("uses LMU world coordinates and draws competitors from lmu-world boundaries", () => {
  const previousWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", { configurable: true, value: { devicePixelRatio: 1 } });
  try {
    const { canvas, fills } = createDrawingHarness();
    const square = [{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 100, z: 100 }, { x: 0, z: 100 }];
    const sample: LiveTrackSample = {
      simulator: "lmu",
      observedAtMs: 1000,
      lapFraction: 0,
      positionM: { x: 50, z: 50 },
      playerCarIndex: 39,
      competitors: [
        { carIndex: 39, position: { x: 50, z: 50 } },
        { carIndex: 42, carNumber: "7", position: { x: 80, z: 20 } },
      ],
    };
    drawLiveTrack({
      canvasRef: { current: canvas },
      sample,
      outline: square,
      noOutline: false,
      isRecorded: false,
      pitLines: [],
      boundaries: { leftEdge: [], rightEdge: [], centerLine: square, pitLane: null, coordSystem: "lmu-world" } as never,
      liveTraceRef: { current: [] },
      deadReckonedPosRef: { current: null },
      lapDistRef: { current: { startDist: 0, totalDist: 0, lastLap: -1 } },
      headingRef: { current: createHeadingState() },
    });

    const markers = fills.filter((fill) => fill.radius === 8);
    expect(markers).toContainEqual({ color: "var(--track-position)", radius: 8, x: 200, y: 150 });
    expect(markers).toContainEqual({ color: "var(--track-competitor)", radius: 8, x: 278, y: 72 });
  } finally {
    Object.defineProperty(globalThis, "window", { configurable: true, value: previousWindow });
  }
});
