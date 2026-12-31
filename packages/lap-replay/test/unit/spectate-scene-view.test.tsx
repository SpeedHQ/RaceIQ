import { fireEvent, screen, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { startedRenderer } from "../support/fake-renderer";
import { GEOGRAPHIC, openSpectate } from "../support/spectate-session";

afterEach(() => {
  mock.restore();
  localStorage.clear();
});

/** happy-dom's wheel events carry no modifier keys. */
function controlWheel(target: Element) {
  const event = new WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true });
  Object.defineProperty(event, "ctrlKey", { value: true });
  fireEvent(target, event);
}
const scene = () => document.querySelector<HTMLElement>("[data-spectate-scene]")!;

for (const [gameId, game] of [["fm-2023", "Forza Motorsport"], ["lmu", "Le Mans Ultimate"]] as const) {
  test(`${game} says while its track loads, clears the message when it stands, and falls back when it cannot be read`, async () => {
    localStorage.setItem("spectate-scenery", "true");
    const { user, clock, flush } = await openSpectate({ gameId, renderer: true });
    const renderer = startedRenderer();
    expect(renderer.sceneryRequest()).toBeUndefined();
    renderer.drawn();
    await flush();
    const message = () => scene().querySelector("[data-evo-scene-status]")!.textContent;
    const first = renderer.sceneryRequest()!;
    expect(message()).toBe(`Loading ${game} track scene…`);
    renderer.reply({ type: "scenery", id: first.id, state: "ready" });
    expect(message()).toBe("");

    const toggle = screen.getByRole("switch", { name: `${game} track scene` });
    await user.click(toggle);
    await user.click(toggle);
    const second = renderer.sceneryRequest()!;
    renderer.reply({ type: "scenery", id: first.id, state: "ready" });
    expect(message()).toBe(`Loading ${game} track scene…`);
    renderer.reply({ type: "scenery", id: second.id, state: "unavailable" });
    expect(message()).toBe(`${game} installation or scene reader unavailable. Showing standard replay.`);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(scene().dataset.sceneReady).toBe("true");
    await user.click(screen.getByRole("button", { name: "Play replay" }));
    expect(clock().playing).toBe("true");
  });
}

test("iRacing says its track comes from measured GPS and numbers the corners of the map", async () => {
  await openSpectate({ gameId: "iracing", loaded: "parts", recordings: { a: GEOGRAPHIC, b: GEOGRAPHIC } });
  expect(within(scene()).getByRole("note").textContent).toMatch(/approximate reference only/);
  const map = screen.getByRole("group", { name: "Circuit segment map" });
  const marks = Array.from(map.querySelectorAll("text"), (mark) => mark.textContent);
  expect(marks).toEqual(expect.arrayContaining(["T1", "T2"]));
  expect(within(map).getAllByRole("img")).toHaveLength(2);
});

test("iRacing without GPS or a map says so instead of claiming a measured track", async () => {
  await openSpectate({ gameId: "iracing", loaded: "parts" });
  const note = within(scene()).getByRole("note");
  expect(note.textContent).toBe("Track placement unavailable: this replay needs aligned track geometry and valid lap distance or native position.");
  expect(note.title).toBe("Uncalibrated official map frame");
});

test.each([["scene.model-unavailable", "Car model unavailable"], ["scene.pose-unavailable", "Recorded car position unavailable"], ["scene.renderer-init", "3D renderer unavailable"]])("%s is explained, and Retry asks the renderer again", async (message, detail) => {
  const { user } = await openSpectate({ renderer: true });
  const renderer = startedRenderer();
  expect(within(scene()).getByText("Loading recorded cars…")).toBeDefined();
  renderer.reply({ type: "error", message });
  const alert = within(scene()).getByRole("alert");
  expect(alert.textContent).toContain(`Scene unavailable: ${detail}`);
  expect(within(scene()).queryByText("Loading recorded cars…")).toBeNull();
  await user.click(within(alert).getByRole("button", { name: "Retry" }));
  expect(renderer.received.filter(({ type }) => type === "retry")).toHaveLength(1);
});

test("a comparison names the car it cannot draw and keeps the scene", async () => {
  const { user } = await openSpectate({ renderer: true });
  const renderer = startedRenderer();
  renderer.reply({ type: "dataset", changed: { sideAState: "ready", sideBState: "model-unavailable" } });
  renderer.reply({ type: "ready", ready: true });
  const notice = within(scene()).getByText("B: Car model unavailable");
  expect(scene().dataset.sceneReady).toBe("true");
  expect(within(scene()).queryByText(/^A: /)).toBeNull();
  await user.click(within(notice.parentElement!).getByRole("button", { name: "Retry" }));
  expect(renderer.received.filter(({ type }) => type === "retry")).toHaveLength(1);
});

test("a drag that leaves the picture still reaches the renderer until the button is released", async () => {
  const { container } = await openSpectate({ renderer: true });
  const renderer = startedRenderer();
  const canvas = container.querySelector("canvas")!;
  const captured = spyOn(canvas, "setPointerCapture").mockImplementation(() => {});
  const inputs = () => renderer.received.flatMap((message) => message.type === "input" ? [message.event] : []);
  fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: "mouse", clientX: 50, clientY: 50 });
  expect(captured).toHaveBeenCalledWith(1);
  fireEvent.pointerMove(document.body, { pointerId: 1, pointerType: "mouse", clientX: 98, clientY: -8 });
  fireEvent.pointerUp(document.body, { pointerId: 1, pointerType: "mouse", clientX: 98, clientY: -8 });
  fireEvent.pointerMove(document.body, { pointerId: 1, pointerType: "mouse", clientX: 200, clientY: 0 });
  expect(inputs()).toMatchObject([{ type: "pointerdown", clientX: 50 }, { type: "pointermove", clientX: 98, clientY: -8 }, { type: "pointerup" }]);
});

test("a held Control key and a pinch reach the renderer as different wheel turns", async () => {
  const { container } = await openSpectate({ renderer: true });
  const renderer = startedRenderer();
  const canvas = container.querySelector("canvas")!;
  const inputs = () => renderer.received.flatMap((message) => message.type === "input" ? [message.event] : []);
  fireEvent.keyDown(document.body, { key: "Control", ctrlKey: true });
  controlWheel(canvas);
  fireEvent.keyUp(document.body, { key: "Control" });
  controlWheel(canvas);
  expect(inputs()).toMatchObject([{ type: "keydown", key: "Control" }, { type: "wheel", deltaY: -100, ctrlKey: true }, { type: "keyup", key: "Control" }, { type: "wheel", deltaY: -100, ctrlKey: true }]);
});

test("a second finger joins the gesture, and touches the browser takes away are cancelled", async () => {
  const { container } = await openSpectate({ renderer: true });
  const renderer = startedRenderer();
  const canvas = container.querySelector("canvas")!;
  const inputs = () => renderer.received.flatMap((message) => message.type === "input" && "pointerId" in message.event ? [`${message.event.type} ${message.event.pointerId}`] : []);
  for (const pointerId of [1, 2]) fireEvent.pointerDown(canvas, { pointerId, pointerType: "touch" });
  fireEvent.pointerMove(document.body, { pointerId: 2, pointerType: "touch", clientX: 56 });
  for (const pointerId of [1, 2]) fireEvent.pointerCancel(document.body, { pointerId, pointerType: "touch" });
  expect(inputs()).toEqual(["pointerdown 1", "pointerdown 2", "pointermove 2", "pointercancel 1", "pointercancel 2"]);
});

test("moving the window to a sharper screen gives the renderer the new pixel ratio once", async () => {
  const { container } = await openSpectate({ renderer: true });
  const renderer = startedRenderer();
  const viewports = () => renderer.received.flatMap((message) => message.type === "viewport" ? [message.viewport.dpr] : []);
  const before = viewports().length;
  const ratio = window.devicePixelRatio;
  try {
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1.5 });
    fireEvent(window, new Event("resize"));
    fireEvent(window, new Event("resize"));
  } finally {
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: ratio });
  }
  expect(viewports().slice(before)).toEqual([1.5]);
  expect(container.querySelector("canvas")).not.toBeNull();
});
