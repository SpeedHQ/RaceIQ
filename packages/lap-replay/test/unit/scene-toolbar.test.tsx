import { screen, waitFor } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { lapLine, boundaries, openScene } from "../support/scene-page";

beforeEach(() => localStorage.clear());
afterEach(() => mock.restore());

type Scene = Awaited<ReturnType<typeof openScene>>;
const setting = ({ renderer }: Scene, name: string) => renderer.received.findLast((message) => message.type === "indicator-setting" && message.setting === name);
async function cycle(scene: Scene, steps: number) {
  const modes = [scene.lineMode()];
  for (let step = 0; step < steps; step++) {
    await scene.user.click(scene.lineButton());
    modes.push(scene.lineMode());
  }
  return modes;
}

test("a personal line reaches the scene with its brake and throttle marks only while it is chosen", async () => {
  const scene = await openScene();
  expect(scene.lineMode()).toBe("off");
  expect(scene.personalLine()).toBeNull();
  expect(await cycle(scene, 3)).toEqual(["off", "track", "generated", "personal"]);
  await waitFor(() => expect(scene.personalLine()?.line.points.length).toBe(13));
  expect(scene.personalLine()!.markers.map(({ at, kind }) => [at, kind])).toEqual([
    [100, "brake"], [160, "throttle-on"], [190, "throttle"], [350, "brake"], [410, "throttle-on"], [440, "throttle"],
  ]);
  await scene.user.click(scene.lineButton());
  expect(scene.lineMode()).toBe("off");
  expect(scene.personalLine()).toBeNull();
});

test("a lap that left the track sends those stretches with the personal line, without one-wheel slips", async () => {
  const slip = { startDistance: 100, endDistance: 110, startFrame: 20, endFrame: 22, maxWheelsOut: 1 } as const;
  const off = { startDistance: 300, endDistance: 340, startFrame: 60, endFrame: 68, maxWheelsOut: 4 } as const;
  const scene = await openScene({ lap: lapLine([slip, off]) });
  expect(scene.personalLine()).toBeNull();
  await cycle(scene, 3);
  await waitFor(() => expect(scene.personalLine()?.excursions).toEqual([off]));
});

test("the generated line is offered beside the game's own line and is still chosen on the next visit", async () => {
  const scene = await openScene();
  const outline = () => scene.renderer.received.findLast((message) => message.type === "outline")!.boundaries!.raceLine;
  await cycle(scene, 1);
  expect(outline()?.[0]).toMatchObject({ z: 1 });
  await cycle(scene, 1);
  expect(scene.lineMode()).toBe("generated");
  expect(outline()?.[0]).toMatchObject({ z: 2 });
  scene.unmount();
  mock.restore();
  expect((await openScene()).lineMode()).toBe("generated");
});

test("F1 starts without a line and skips the generated choice when the game brings no line of its own", async () => {
  const scene = await openScene({ gameId: "f1-2025", track: boundaries("generated") });
  expect(screen.getByRole("button", { name: "Racing line" })).toBeDefined();
  expect(await cycle(scene, 3)).toEqual(["off", "track", "personal", "off"]);
});

test("a saved generated line falls back to the track's line where only that one exists", async () => {
  localStorage.setItem("spectate-racing-line-mode", "generated");
  expect((await openScene({ track: boundaries("generated") })).lineMode()).toBe("track");
});

test("an opponent's lap opens with the racing line and offers no personal line", async () => {
  expect(await cycle(await openScene({ opponent: true }), 3)).toEqual(["track", "generated", "off", "track"]);
});

test("a personal line saved for an opponent's lap turns the line off", async () => {
  localStorage.setItem("spectate-opponent-racing-line-mode", "personal");
  expect((await openScene({ opponent: true })).lineMode()).toBe("off");
});

test("a lap whose car position is missing says so without naming a side", async () => {
  const scene = await openScene();
  scene.renderer.reply({ type: "dataset", changed: { sideAState: "pose-unavailable" } });
  scene.renderer.reply({ type: "ready", ready: true });
  expect(screen.getByText("Recorded car position unavailable").closest("[role=alert]")).not.toBeNull();
});

test("line similarity shows only on a track with a racing line", async () => {
  const scene = await openScene();
  const similarity = () => screen.queryByRole("region", { name: "Line similarity · Racing line" });
  scene.renderer.drawn();
  scene.renderer.reply({ type: "racing-line", available: false, spread: null });
  expect(similarity()).toBeNull();
  scene.renderer.reply({ type: "racing-line", available: true, spread: { times: [0, 6, 12], spreadM: [1, 1, 1] } });
  expect(similarity()!.textContent).toContain("80%");
  expect(similarity()!.textContent).toContain("Mean spread: 1.00 m");
});

test("the car model, tire info, trail and line buttons change the 3D scene", async () => {
  const scene = await openScene();
  const model = () => scene.renderer.received.findLast((message) => message.type === "car-model-mode")!.mode;
  const shown = [model()];
  for (const name of ["Solid", "Hidden", "Wire"]) {
    await scene.user.click(screen.getByRole("button", { name }));
    shown.push(model());
  }
  expect(shown).toEqual(["solid", "hidden", "wire", "solid"]);
  await scene.user.click(screen.getByRole("switch", { name: "Tire Info" }));
  expect(scene.renderer.received.findLast((message) => message.type === "tire-info")).toMatchObject({ enabled: true });
  await scene.user.click(screen.getByRole("button", { name: "Tire trails · Off" }));
  await scene.user.click(screen.getByRole("button", { name: "Tire trails" }));
  expect(scene.renderer.received.findLast((message) => message.type === "tire-trail-mode")).toMatchObject({ mode: "full" });
  await scene.user.click(scene.lineButton());
  expect(setting(scene, "racing-line")).toMatchObject({ enabled: true });
});

test.each([["spectate-tire-trails", "Tire trails"], ["spectate-full-tire-trails", "Full-lap tire trails"]])("a trail choice saved by an older version under %s still counts", async (key, label) => {
  localStorage.setItem(key, "true");
  await openScene();
  expect(screen.getByRole("button", { name: label })).toBeDefined();
});

test.each([["ac-evo", "AC EVO"], ["f1-2025", "F1 25"]] as const)("%s keeps its track scene off until chosen, and remembers the choice", async (gameId, name) => {
  const scene = await openScene({ gameId });
  scene.renderer.drawn();
  const toggle = () => document.querySelector<HTMLElement>("[data-replay-scenery-toggle]")!;
  expect(toggle().getAttribute("aria-label")).toContain(name);
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(scene.renderer.sceneryRequest()).toBeUndefined();
  await scene.user.click(toggle());
  expect(scene.renderer.sceneryRequest()).toMatchObject({ trackId: "2" });
  scene.renderer.reply({ type: "scenery", id: scene.renderer.sceneryRequest()!.id, state: "not-found" });
  expect(screen.getByText(/No installed .* Showing standard replay/).textContent).toContain(name);
  expect(document.querySelector<HTMLElement>("[data-replay-scene]")!.dataset.sceneReady).toBe("true");
  scene.unmount();
  mock.restore();
  const again = await openScene({ gameId });
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  again.renderer.drawn();
  await waitFor(() => expect(again.renderer.sceneryRequest()).toBeDefined());
  await again.user.click(toggle());
  again.unmount();
  mock.restore();
  await openScene({ gameId });
  expect(toggle().getAttribute("aria-checked")).toBe("false");
});

test("the wireframe button appears with the scenery and reloads it in the other style", async () => {
  const scene = await openScene();
  scene.renderer.drawn();
  const wireframe = () => screen.queryByRole("switch", { name: "AC EVO wireframe scenery" });
  expect(wireframe()).toBeNull();
  await scene.user.click(screen.getByRole("switch", { name: "AC EVO track scene" }));
  expect(scene.renderer.sceneryRequest()).toMatchObject({ style: "textured" });
  await scene.user.click(wireframe()!);
  expect(scene.renderer.sceneryRequest()).toMatchObject({ style: "wireframe" });
  expect(wireframe()!.getAttribute("aria-checked")).toBe("true");
});

test("a battery focus saved for another game falls back to Inputs in Forza", async () => {
  localStorage.setItem("spectate-focus-mode", "ers");
  await openScene({ gameId: "fm-2023" });
  expect(screen.queryByRole("button", { name: "ERS mode" })).toBeNull();
  expect(screen.getByRole("button", { name: "Inputs" }).getAttribute("aria-pressed")).toBe("true");
});
