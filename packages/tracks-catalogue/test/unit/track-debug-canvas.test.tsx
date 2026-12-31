import { fireEvent, render, screen } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type { TrackBoundaries, TrackSectors } from "@raceiq/shared/racing/tracks/track-info";
import type { ComponentProps } from "react";
import { TrackDebugCanvas } from "../../ui/track/debug/TrackDebugCanvas";

type Point = [number, number];

/** What the last frame of one canvas shows. */
class Drawing {
  lines: { width: number; points: Point[] }[] = [];
  labels: string[] = [];
  start: Point | null = null;
  private path: Point[] = [];

  readonly context = this.createContext();

  private createContext(): CanvasRenderingContext2D {
    const addPoint = (x: number, y: number) => { this.path.push([Math.round(x), Math.round(y)]); };
    const settings: Record<PropertyKey, unknown> = {
      beginPath: () => { this.path = []; },
      moveTo: addPoint,
      lineTo: addPoint,
      arc: (x: number, y: number) => { this.start = [Math.round(x), Math.round(y)]; },
      stroke: () => { if (this.path.length > 0) this.lines.push({ width: Number(settings.lineWidth), points: this.path }); },
      fillText: (text: string) => { this.labels.push(text); },
      clearRect: () => { this.lines = []; this.labels = []; this.start = null; },
      measureText: () => ({ width: 10 }),
      getImageData: () => ({ data: [1, 2, 3, 255] }),
    };
    return new Proxy(settings, { get: (target, name) => target[name] ?? (() => undefined) }) as never;
  }
}

const SIZE = 240;
const OUTLINE = [{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 100, z: 100 }, { x: 0, z: 100 }];
const EDGES: TrackBoundaries = {
  leftEdge: [{ x: -10, z: -10 }, { x: 110, z: -10 }, { x: 110, z: 110 }, { x: -10, z: 110 }],
  rightEdge: [{ x: 10, z: 10 }, { x: 90, z: 10 }, { x: 90, z: 90 }, { x: 10, z: 90 }],
  pitLane: [{ x: 0, z: 0 }, { x: 0, z: 50 }],
  coordSystem: "standard-xyz",
};
const SEGMENTS: TrackSectors = {
  totalDist: 400,
  segments: [
    { type: "corner", name: "", number: 1, startFrac: 0, endFrac: 0.5, startIdx: 0, endIdx: 2 },
    { type: "straight", name: "", startFrac: 0.5, endFrac: 1, startIdx: 2, endIdx: 3 },
  ],
};

let drawings: Map<HTMLCanvasElement, Drawing>;

beforeEach(() => {
  drawings = new Map();
  spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: SIZE, height: SIZE } as DOMRect);
  spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    const drawing = drawings.get(this) ?? new Drawing();
    drawings.set(this, drawing);
    return drawing.context as never;
  });
});
afterEach(() => mock.restore());

function openDebugMap(props: Partial<ComponentProps<typeof TrackDebugCanvas>> = {}) {
  const view = (extra: typeof props) => <TrackDebugCanvas outline={OUTLINE} boundaries={null} {...props} {...extra} />;
  const { container, rerender } = render(view({}));
  const canvas = container.querySelector("canvas")!;
  return { canvas, drawing: () => drawings.get(canvas)!, change: (extra: typeof props) => rerender(view(extra)) };
}

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const widths = (drawing: Drawing) => drawing.lines.map(({ width }) => width);

test("a track without edges shows its recorded line as a closed loop", () => {
  const { drawing } = openDebugMap();
  expect(drawing().lines).toEqual([{ width: 2.5, points: [[20, 20], [220, 20], [220, 220], [20, 220], [20, 20]] }]);
  expect(drawing().start).toEqual([20, 20]);
  expect(drawing().labels).toEqual(["Center"]);
});

test("a track with edges shows both edges and the pit lane instead of the recorded line", () => {
  const { drawing, change } = openDebugMap({ boundaries: EDGES });
  expect(drawing().lines).toEqual([
    { width: 1.5, points: [[20, 20], [220, 20], [220, 220], [20, 220]] },
    { width: 1.5, points: [[53, 53], [187, 53], [187, 187], [53, 187]] },
    { width: 2, points: [[37, 37], [37, 120]] },
  ]);
  expect(drawing().start).toEqual([37, 37]);
  expect(drawing().labels).toEqual(["Center", "Left edge", "Right edge", "Pit lane"]);

  change({ editingSegments: true });
  expect(drawing().lines).toEqual([]);
  change({ boundaries: { ...EDGES, pitLane: null } });
  expect(widths(drawing())).toEqual([1.5, 1.5]);
  expect(drawing().labels).toEqual(["Center", "Left edge", "Right edge"]);
});

test("edges are divided at the segments", () => {
  const { drawing } = openDebugMap({ boundaries: { ...EDGES, pitLane: null }, displaySectors: SEGMENTS });
  expect(drawing().lines.slice(0, 4)).toEqual([
    { width: 2, points: [[20, 20], [220, 20], [220, 220]] },
    { width: 2, points: [[220, 220], [20, 220]] },
    { width: 2, points: [[53, 53], [187, 53], [187, 187]] },
    { width: 2, points: [[187, 187], [53, 187]] },
  ]);
});

test("the map switches between named segments and the three sectors, and editing picks the one being edited", () => {
  const { drawing, change } = openDebugMap({ displaySectors: SEGMENTS, sectorBounds: { s1End: 0.25, s2End: 0.5 } });
  expect(drawing().labels).toEqual(["T1", "S1", "Center"]);
  expect(widths(drawing())).toEqual([2.5, 2, 2]);

  press("Segments");
  expect(drawing().labels).toEqual(["Center"]);
  expect(drawing().lines.slice(1)).toEqual([
    { width: 4, points: [[20, 20], [220, 20]] },
    { width: 4, points: [[220, 20], [220, 220]] },
    { width: 4, points: [[220, 220], [20, 220]] },
  ]);

  change({ editingSegments: true });
  expect(screen.getByRole("button", { name: "Segments" })).toBeDefined();
  expect(widths(drawing())).toEqual([2.5, 4, 4, 2, 2]);
  change({ editingSectors: true });
  expect(screen.getByRole("button", { name: "Sectors" })).toBeDefined();
});

test("the map zooms and moves until the driver resets it", () => {
  const { canvas, drawing } = openDebugMap();
  press("+");
  expect(drawing().start).toEqual([-5, -5]);
  fireEvent.mouseDown(canvas, { clientX: 0, clientY: 0 });
  fireEvent.mouseMove(canvas, { clientX: 15, clientY: 10 });
  expect(drawing().start).toEqual([10, 5]);
  fireEvent.mouseUp(canvas);
  fireEvent.mouseMove(canvas, { clientX: 60, clientY: 60 });
  expect(drawing().start).toEqual([10, 5]);
  press("1.3x");
  expect(drawing().start).toEqual([20, 20]);
  expect(screen.queryByRole("button", { name: /x$/ })).toBeNull();
  press("-");
  expect(screen.getByRole("button", { name: "0.8x" })).toBeDefined();
});

test("the facts under the map leave out what is unknown", () => {
  const { change } = openDebugMap({ trackLengthKm: 4.2, corners: 12, straights: 3, trackCreatedAt: "2026-01-02 12:00:00" });
  expect(screen.getByText("4.2 km")).toBeDefined();
  expect(screen.getByText("12 corners")).toBeDefined();
  expect(screen.getByText("3 straights")).toBeDefined();
  expect(screen.getByText(/2026/)).toBeDefined();
  change({ corners: 0, straights: undefined, trackCreatedAt: undefined });
  expect(screen.getByText("4.2 km")).toBeDefined();
  expect(screen.queryByText(/corners|straights|2026/)).toBeNull();
});
