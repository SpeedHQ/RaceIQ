import { afterEach, beforeEach, expect, test } from "bun:test";
import type { DrawTrackOptions, Point } from "@raceiq/shared/racing/tracks/track-info";
import { drawTrack } from "../../src/canvas/draw-track";

let previousWindow: PropertyDescriptor | undefined;
beforeEach(() => {
  previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { devicePixelRatio: 1 } });
});
afterEach(() => {
  if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

/** Everything painted, in order: how it was painted, then the shape. */
function paint(size: number, outline: Point[], large: boolean, options?: DrawTrackOptions): string[] {
  const painted: string[] = [];
  let shape: string[] = [];
  const round = (value: number) => String(Math.round(value * 100) / 100);
  const add = (name: string, ...values: number[]) => { shape.push(name + values.map(round).join(",")); };
  const context = {
    fillStyle: "", strokeStyle: "", font: "", textAlign: "start", globalAlpha: 1, lineWidth: 1, lineCap: "butt", lineJoin: "miter",
    scale() {}, clearRect() {}, save() {}, restore() {}, setLineDash() {},
    measureText: () => ({ width: 10 }),
    beginPath: () => { shape = []; },
    moveTo: (x: number, y: number) => add("M", x, y),
    lineTo: (x: number, y: number) => add("L", x, y),
    closePath: () => add("Z"),
    arc: (x: number, y: number, radius: number) => add("O", x, y, radius),
    roundRect: (x: number, y: number, width: number, height: number) => add("R", x, y, width, height),
    stroke() { painted.push(`stroke ${context.strokeStyle} ${context.lineWidth} ${context.globalAlpha}: ${shape.join(" ")}`); },
    fill() { painted.push(`fill ${context.fillStyle} ${context.globalAlpha}: ${shape.join(" ")}`); },
    fillText: (text: string, x: number, y: number) => { painted.push(`text ${context.fillStyle} ${context.globalAlpha}: ${text} ${round(x)},${round(y)}`); },
  };
  const canvas = { width: 0, height: 0, getContext: () => context, getBoundingClientRect: () => ({ width: size, height: size }) };
  drawTrack(canvas as unknown as HTMLCanvasElement, outline, large, options);
  return painted;
}

// On a 140 px map with its 20 px margin, one metre is one pixel. The last side of the square is not part of the outline.
const square: Point[] = [{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 100, z: 100 }, { x: 0, z: 100 }];
const largeOutline = "stroke var(--track-outline-strong) 4 1: M20,20 L120,20 L120,120 L20,120 L20,20";
const largeStart = [
  "fill var(--track-start) 1: O20,20,5",
  "stroke var(--track-start) 2 1: M20,20 L20,38",
  "fill var(--track-start) 1: M20,38 L25,28 L15,28 Z",
];

test("a thumbnail shows the outline, a plain line, the start and the driving direction", () => {
  expect(paint(124, square, false)).toEqual([
    "stroke var(--track-outline) 2.5 1: M12,12 L112,12 L112,112 L12,112 L12,12",
    "stroke var(--track-edge) 1.5 1: M12,12 L112,12 L112,112 L12,112 L12,12",
    "fill var(--track-start) 1: O12,12,3",
    "stroke var(--track-start) 1.5 1: M12,12 L12,24",
    "fill var(--track-start) 1: M12,24 L15,18 L9,18 Z",
  ]);
});

test("sectors split at their share of the lap distance, with a dot at every boundary but the finish line", () => {
  expect(paint(140, square, true, { sectorOverride: { starts: [0, 0.5] } })).toEqual([
    largeOutline,
    "stroke var(--sector-1) 3 0.9: M20,20 L120,20 L120,120",
    "fill var(--track-label-background) 0.9: R95,11,18,13",
    "text var(--sector-1) 1: S1 104,21",
    "stroke var(--sector-2) 3 0.9: M120,120 L20,120",
    "fill var(--sector-2) 1: O120,120,5",
    "stroke var(--track-label-background) 1.5 1: O120,120,5",
    "fill var(--track-label-background) 0.9: R-0.31,99.69,18,13",
    "text var(--sector-2) 1: S2 8.69,109.69",
    ...largeStart,
  ]);
});

test("a highlighted sector fades the others and is the only one with a label", () => {
  expect(paint(140, square, true, { sectorOverride: { starts: [0, 0.5] }, sectorColors: ["red", "blue"], highlightedSector: 1 })).toEqual([
    largeOutline,
    "stroke red 3 0.2: M20,20 L120,20 L120,120",
    "stroke blue 6 1: M120,120 L20,120",
    "fill blue 1: O120,120,5",
    "stroke var(--track-label-background) 1.5 1: O120,120,5",
    "fill var(--track-label-background) 0.9: R-0.31,99.69,18,13",
    "text blue 1: S2 8.69,109.69",
    ...largeStart,
  ]);
});

const segments: NonNullable<DrawTrackOptions["sectors"]>["segments"] = [
  { type: "corner", name: "Hairpin", startFrac: 0, endFrac: 0.5, startIdx: 0, endIdx: 1 },
  { type: "corner", name: "Esses", startFrac: 0.5, endFrac: 1, startIdx: 1, endIdx: 2 },
];

test("corner names come after every line, over track limits, pit road and racing line", () => {
  expect(paint(140, square, true, {
    sectors: { segments, totalDist: 300 },
    edges: { leftEdge: [{ x: 0, z: 10 }, { x: 90, z: 10 }], rightEdge: [] },
    pitLines: [{ kind: "pit-road", points: [{ x: 10, z: 0 }, { x: 50, z: 5 }] }],
    racingLine: [{ x: 0, z: 1 }, { x: 99, z: 1 }],
  })).toEqual([
    "stroke var(--track-edge) 1 1: M20,30 L110,30",
    largeOutline,
    "stroke var(--track-pit-road) 1.5 1: M30,20 L70,25",
    "stroke var(--track-corner-series-1) 3 0.85: M20,20 L120,20 L120,120",
    "stroke var(--track-corner-series-2) 3 0.85: M120,120 L20,120",
    "fill var(--track-corner-series-2) 1: O120,120,3",
    "stroke var(--track-label-background) 1 1: O120,120,3",
    "stroke var(--track-racing-line) 2 1: M20,21 L119,21",
    "fill var(--track-label-background) 0.85: R98,14,16,14",
    "text var(--track-corner-series-1) 0.95: Hairpin 106,23",
    "fill var(--track-label-background) 0.85: R2.1,104.1,16,14",
    "text var(--track-corner-series-2) 0.95: Esses 10.1,113.1",
    ...largeStart,
  ]);
});

test("a segment too short to reach the outline's last point is still drawn there", () => {
  const short: typeof segments = [segments[0]!, { type: "straight", name: "", startFrac: 0.95, endFrac: 1, startIdx: 3, endIdx: 3 }];
  expect(paint(140, square, true, { sectors: { segments: short, totalDist: 300 } }).filter((shape) => shape.includes("O20,120,3"))).toHaveLength(2);
});

test("a highlighted segment stands out and is the only one with a name", () => {
  expect(paint(140, square, true, { sectors: { segments, totalDist: 300 }, highlightedSegments: [0, 9] })).toEqual([
    largeOutline,
    "stroke var(--app-accent) 6 1: M20,20 L120,20 L120,120",
    "stroke var(--track-corner-series-2) 3 0.2: M120,120 L20,120",
    "fill var(--track-label-background) 0.85: R98,14,16,14",
    "text var(--app-accent) 0.95: Hairpin 106,23",
    ...largeStart,
  ]);
});
