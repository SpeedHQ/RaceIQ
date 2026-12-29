import { answerRequests, fireEvent, renderWithQueries, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import type { TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
import { SceneRuntime, type SceneSource } from "@raceiq/scene-3d/wireframe/SceneRuntime";
import type { ComponentProps } from "react";
import { WebGPURenderer } from "three/webgpu";
import { CarWireframe } from "../../src/components/CarWireframe";
import { ControlLabelsHost } from "../../src/features/control-labels-host";

initGameAdapters();

type SceneConfig = Parameters<SceneRuntime["updateConfig"]>[0];
let scene: SceneConfig;
let close = () => {};

beforeEach(() => {
  // happy-dom has no graphics device; the component only hands its settings to the scene.
  spyOn(SceneRuntime.prototype, "init").mockResolvedValue(undefined);
  spyOn(SceneRuntime.prototype, "updateConfig").mockImplementation((config) => { scene = config; });
  spyOn(WebGPURenderer.prototype, "dispose").mockImplementation(() => {});
});
afterEach(() => {
  close();
  mock.restore();
  localStorage.clear();
});

const frameOf = (values: Record<string, unknown>): SemanticAnalysisFrame =>
  ({ values, states: Object.fromEntries(Object.keys(values).map((id) => [id, "ok"])), freshness: {} });
const placed = frameOf({ "motion.position-x": 1, "motion.position-z": 2, "motion.yaw": 0 });
const unplaced = frameOf({});
const onLap = frameOf({ "timing.lap-fraction": 0.5 });
const points = [{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 100, z: 100 }, { x: 0, z: 0 }];
const projection: TrackProjection = { points, source: "official-svg", units: "m", start: "start-finish", direction: "forward" };
const projectionWithEdges: TrackProjection = { ...projection, boundaries: { leftEdge: points, rightEdge: points, centerLine: points, pitLane: null, coordSystem: "test" } };

type Props = ComponentProps<typeof CarWireframe>;
function wireframe(gameId: NonNullable<Props["gameId"]>, frame: SemanticAnalysisFrame, extra: Partial<Props> = {}) {
  const telemetry = [frame];
  const source: SceneSource = { framesRef: { current: telemetry }, cursorRef: { current: 0 }, playing: false, playbackSpeed: 1, seekGeneration: 0, recording: false };
  return <ControlLabelsHost><CarWireframe gameId={gameId} frame={frame} telemetry={telemetry} cursorIdx={0} source={source} protectedDataEnabled={false} {...extra} /></ControlLabelsHost>;
}
function open(ui: ReturnType<typeof wireframe>) {
  const rendered = renderWithQueries(ui);
  close = rendered.unmount;
  return rendered;
}
const positionToggles = () => ({ track: scene.toggles.track, racingLine: scene.toggles.racingLine, trails: scene.toggles.trails, inputs: scene.toggles.inputs });

test("an iRacing replay says how the car was placed on the track", () => {
  const { rerender } = open(wireframe("iracing", unplaced, { trackGeometryLoading: true }));
  const notice = () => screen.getByRole("status").textContent;
  expect(notice()).toContain("Loading track geometry");
  rerender(wireframe("iracing", unplaced, { trackGeometryError: true }));
  expect(notice()).toContain("could not be loaded");
  rerender(wireframe("iracing", unplaced));
  expect(notice()).toContain("Track placement unavailable");
  rerender(wireframe("iracing", onLap, { trackProjection: projection }));
  expect(notice()).toContain("Track edges unavailable");
  rerender(wireframe("iracing", onLap, { trackProjection: projectionWithEdges }));
  expect(notice()).toContain("Position and edges use the official map");
  expect(scene.boundarySpace).toBe("lap-fraction");
});

test("the scene only draws what the car's position allows", () => {
  const { rerender } = open(wireframe("iracing", unplaced));
  expect(positionToggles()).toEqual({ track: false, racingLine: false, trails: false, inputs: false });
  rerender(wireframe("iracing", onLap, { trackProjection: projection }));
  expect(positionToggles()).toEqual({ track: true, racingLine: false, trails: false, inputs: true });
});

test("a game with world positions shows no placement notice", () => {
  open(wireframe("fm-2023", placed));
  expect(screen.queryByRole("status")).toBeNull();
  expect(scene.boundarySpace).toBe("native");
  expect(scene.toggles.track).toBe(true);
});

test("the body button cycles wire, solid and hidden", async () => {
  const { user } = open(wireframe("fm-2023", placed));
  for (const [label, next] of [["Wire", "solid"], ["Solid", "hidden"], ["Hidden", "wire"]] as const) {
    await user.click(screen.getByRole("button", { name: label }));
    expect(scene.toggles.solid).toBe(next);
  }
});

test("the 3D view reads out each tire temperature", () => {
  const frame = frameOf({ "tire.temperature.surface.representative": [90, 91, null, 93] });
  open(wireframe("fm-2023", frame, { tempLabel: "°T" }));
  expect(screen.getByRole("img", { name: /3D tire temperatures/ }).getAttribute("aria-label")).toMatch(/^3D tire temperatures FL \d+°T, FR \d+°T, RL Unavailable, RR \d+°T$/);
});

test("the car viewer moves the model, puts it back on cancel and saves the new offset", async () => {
  const calls = answerRequests({ "PUT /api/car-model-configs/42": { ok: true } });
  const carModel = { modelPath: "/car.glb", glbOffsetX: 0.1, hasModel: true } as Props["carModel"];
  const { user } = open(wireframe("fm-2023", placed, { minimal: true, carId: "42", carModel }));
  const move = async (offset: string) => {
    await user.click(screen.getByRole("button", { name: "Edit Model" }));
    fireEvent.change(screen.getByRole("slider"), { target: { value: offset } });
  };
  await move("0.25");
  expect(screen.getByText("250mm")).toBeDefined();
  expect(scene.modelOffsetX).toBe(0.25);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(scene.modelOffsetX).toBe(0.1);

  await move("0.3");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Saved" })).toBeDefined());
  expect(calls.find(({ method }) => method === "PUT")?.body).toEqual({ glbOffsetX: 0.3 });
});

test("a car without its own model cannot be edited, and hidden controls stay hidden", () => {
  const carModel = { modelPath: "/car.glb", hasModel: false } as Props["carModel"];
  const { rerender } = open(wireframe("fm-2023", placed, { minimal: true, carModel }));
  expect(screen.getByRole("switch", { name: "Dims" })).toBeDefined();
  expect(screen.queryByRole("button", { name: "Edit Model" })).toBeNull();
  rerender(wireframe("fm-2023", placed, { minimal: true, carModel, hideControls: true }));
  expect(screen.queryAllByRole("button")).toEqual([]);
  expect(screen.queryByRole("switch")).toBeNull();
});
