import { act, answerRequests, renderWithQueries, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, type Mock, mock, spyOn, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { SceneRuntime, type SceneSource } from "@raceiq/scene-3d/wireframe/SceneRuntime";
import { useRef } from "react";
import { WebGPURenderer } from "three/webgpu";
import { WelcomeScene } from "../../src/components/onboarding/WelcomeScene";

initGameAdapters();

const HZ = 60;
const frames = Array.from({ length: 100 }, (_, index) => ({
  values: { "motion.position-x": index, "motion.position-z": 0, "motion.yaw": 0, "timing.current-lap": index / HZ },
  states: {},
  freshness: {},
}));
const WINDOW = { width: 1600, height: 1000 };
const AREA = { left: 100, top: 50, width: 1200, height: 640 };

let source: SceneSource;
let requestFrame: Mock<SceneRuntime["requestFrame"]>;
const sceneRuntime = () => requestFrame.mock.contexts.at(-1) as SceneRuntime | undefined;
let pendingFrames: Map<number, FrameRequestCallback>;
let init: Mock<SceneRuntime["init"]>;
let dispose: Mock<SceneRuntime["dispose"]>;
let close = () => {};

beforeEach(() => {
  pendingFrames = new Map();
  let id = 0;
  spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => { pendingFrames.set(++id, callback); return id; });
  spyOn(globalThis, "cancelAnimationFrame").mockImplementation((handle) => { pendingFrames.delete(handle); });
  spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(WINDOW.width);
  spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(WINDOW.height);
  spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return (this.dataset.testid === "area" ? AREA : { left: 0, top: 0, ...WINDOW }) as DOMRect;
  });
  // happy-dom has no graphics device; the scene is only told what to draw.
  init = spyOn(SceneRuntime.prototype, "init").mockResolvedValue(undefined);
  dispose = spyOn(SceneRuntime.prototype, "dispose");
  spyOn(SceneRuntime.prototype, "updateConfig").mockImplementation(() => {});
  spyOn(SceneRuntime.prototype, "setSource").mockImplementation((next) => { source = next; });
  requestFrame = spyOn(SceneRuntime.prototype, "requestFrame").mockResolvedValue(undefined);
  spyOn(WebGPURenderer.prototype, "dispose").mockImplementation(async () => {});
});
afterEach(() => {
  close();
  mock.restore();
});

function Welcome() {
  const area = useRef<HTMLDivElement>(null);
  return <><WelcomeScene area={area} /><div ref={area} data-testid="area" /></>;
}
function open(lap: unknown = { hz: HZ, frames }) {
  const calls = answerRequests({ "GET /demo-lap.json.gz": lap });
  const rendered = renderWithQueries(<Welcome />);
  close = rendered.unmount;
  return { ...rendered, calls };
}
const drive = (now: number) => act(() => {
  const due = [...pendingFrames.values()];
  pendingFrames.clear();
  for (const callback of due) callback(now);
});
const canvas = () => document.querySelector("canvas");

test("the demo lap plays in recorded time, starts over at its end and only loads public files", async () => {
  const { calls } = open();
  await waitFor(() => expect(sceneRuntime()).toBeDefined());
  expect(source.playing).toBe(true);
  const { cursorRef, seekGeneration } = source;
  const start = cursorRef.current;
  drive(1_000);
  drive(1_050);
  expect(cursorRef.current).toBe(start + 3);
  for (let step = 1; step <= 14; step++) drive(1_050 + step * 100);
  expect(cursorRef.current).toBeLessThan(start);
  expect(source.seekGeneration).toBe(seekGeneration + 1);
  expect(calls.map(({ path }) => path)).toEqual(["/demo-lap.json.gz"]);
});

test("the car stays inside the area the page leaves for it", async () => {
  open();
  await waitFor(() => expect(sceneRuntime()?.camera.view?.enabled).toBe(true));
  const { zoom, view } = sceneRuntime()!.camera;
  expect(zoom).toBeCloseTo(1);
  const lookedAt = { x: WINDOW.width / 2 - view!.offsetX, y: WINDOW.height / 2 - view!.offsetY };
  expect(lookedAt.x).toBeCloseTo(AREA.left + AREA.width / 2);
  expect(lookedAt.y - 0.2 * WINDOW.height).toBeCloseTo(AREA.top);
  expect(lookedAt.y + 0.44 * WINDOW.height).toBeCloseTo(AREA.top + AREA.height);
});

test("reduced motion shows a still frame", async () => {
  const matchMedia = window.matchMedia.bind(window);
  spyOn(window, "matchMedia").mockImplementation((query) => Object.defineProperty(matchMedia(query), "matches", { value: query.includes("reduced-motion") }));
  open();
  await waitFor(() => expect(sceneRuntime()).toBeDefined());
  const start = source.cursorRef.current;
  drive(1_000);
  drive(1_100);
  expect(source.playing).toBe(false);
  expect(source.cursorRef.current).toBe(start);
});

test("leaving the page stops playback and frees the scene", async () => {
  const globals = Object.keys(window);
  const { unmount } = open();
  await waitFor(() => expect(sceneRuntime()).toBeDefined());
  drive(1_000);
  unmount();
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(canvas()).toBeNull();
  expect(pendingFrames.size).toBe(0);
  expect(Object.keys(window)).toEqual(globals);
});

test.each([["an empty demo lap", { frames: [] }], ["a missing demo lap", null]])("%s leaves the page plain", async (_, lap) => {
  const { calls, queryClient } = open(lap);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(calls).toHaveLength(1);
  expect(canvas()).toBeNull();
  expect(document.body.textContent).toBe("");
});

test("a missing graphics device leaves the page plain", async () => {
  init.mockRestore();
  spyOn(WebGPURenderer.prototype, "init").mockRejectedValue(new Error("no graphics device"));
  open();
  await waitFor(() => expect(canvas()?.closest("[hidden]")).toBeTruthy());
  expect(screen.queryByRole("alert", { hidden: true })).toBeNull();
  expect(document.body.textContent).toBe("");
});
