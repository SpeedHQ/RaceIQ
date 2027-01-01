import { answerRequests, controlLabels, fireEvent, renderWithQueries, screen, testQueryClient, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { useState } from "react";
import { Vector3 } from "three";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import type { PaintDesign, PaintDocument, PaintLayer, SavedCar } from "../../contracts";
import { PaintShopPage, type PaintShopSelection } from "../../ui/PaintShopPage";
import type { CreatePaintStage } from "../../ui/useCarStage";
import { fakeStage } from "../support/ui-stage";

afterEach(() => { mock.restore(); });

const CAR = "ks_test_gt3";
const CHANGES = "/api/paint-shop/designs/design-1/changes";
const SAVED_CARS = "/api/paint-shop/designs/design-1/saved-cars";
const EXPORT = "/api/paint-shop/designs/design-1/export";

const stripe: PaintLayer = {
  id: "stripe-1", kind: "stripe", name: "Centre stripe", color: "#ffffff", opacity: 1, finish: "gloss",
  placement: { side: "left", x: 0.5, y: 0.5, width: 1, height: 0.2, rotation: 0, mirror: "none" },
};

const design = (revision: number, color: string, layers: PaintLayer[] = []): PaintDesign => ({
  id: "design-1", carId: CAR, name: "Team colours", revision, canUndo: revision > 0,
  document: { base: { color, finish: "gloss" }, layers }, updatedAt: "2026-01-01T00:00:00.000Z",
});

const savedCar = (digit: number, changes: Partial<SavedCar> = {}): SavedCar => ({
  id: `${digit}`.repeat(8) + "-0000-0000-0000-000000000000", savedAt: `2026-01-0${digit}T12:00:00.000Z`, takesLivery: true, otherLivery: null, ...changes,
});

type Routes = Parameters<typeof answerRequests>[0];

function openPaintShop(routes: Routes, createStage: CreatePaintStage) {
  const calls = answerRequests({
    "GET /api/ac-evo/cars": [{ id: CAR, name: "Test GT3" }],
    "GET /api/paint-shop/designs": { designs: [design(0, "#ffffff", [stripe])] },
    "GET /api/paint-shop/designs/design-1/chat": { messages: [] },
    "GET /api/replay/evo-scene/car.glb": () => new Response(new ArrayBuffer(8)),
    ...routes,
  });
  function Page() {
    const [selection, setSelection] = useState<PaintShopSelection>({ carId: CAR, designId: null });
    return <ControlLabelsProvider labels={controlLabels}><PaintShopPage selection={selection} onSelectionChange={setSelection} createStage={createStage} /></ControlLabelsProvider>;
  }
  const router = createRouter({ routeTree: createRootRoute({ component: Page }), history: createMemoryHistory() });
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
  renderWithQueries(<RouterProvider router={router as never} />, queryClient);
  const posted = (route: string) => calls.filter(({ method, path }) => method === "POST" && path === route).map(({ body }) => body);
  return { changes: () => posted(CHANGES), exports: () => posted(EXPORT) as FormData[] };
}

function setValue(field: HTMLElement, value: string) {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value } });
  fireEvent.keyUp(field);
}

const carReady = () => waitFor(() => expect(screen.getByTestId("paint-stage").dataset.status).toBe("ready"));
async function openExport() {
  await carReady();
  fireEvent.click(await screen.findByRole("button", { name: "Use in game" }));
}
const exportButton = () => screen.findByRole<HTMLButtonElement>("button", { name: "Export" });
const baseColor = () => screen.findByLabelText("Colour");
const lastShown = (shown: PaintDocument[]) => shown.at(-1)!;

test("P2, E5 a colour being dragged shows on the car at once and is saved once, without an AI provider", async () => {
  const { createStage, shown } = fakeStage();
  const { changes } = openPaintShop({ [`POST ${CHANGES}`]: { design: design(1, "#0000ff", [stripe]) } }, createStage);
  const color = await baseColor();
  await carReady();
  expect(await screen.findByRole("link", { name: "Set up AI" })).toBeTruthy();

  setValue(color, "#ff0000");
  setValue(color, "#0000ff");
  expect(lastShown(shown).base.color).toBe("#0000ff");
  expect(changes()).toEqual([]);

  fireEvent.blur(color);
  await waitFor(() => expect(changes()).toEqual([{ baseRevision: 0, change: { type: "set_base_paint", base: { color: "#0000ff", finish: "gloss" } } }]));
  expect(lastShown(shown).base.color).toBe("#0000ff");
});

test("P2 edits made while one is being saved wait for its revision", async () => {
  const { createStage } = fakeStage();
  const first = Promise.withResolvers<object>();
  let saves = 0;
  const { changes } = openPaintShop({
    [`POST ${CHANGES}`]: () => ++saves === 1 ? first.promise : { design: design(2, "#ff0000") },
  }, createStage);
  const color = await baseColor();
  setValue(color, "#ff0000");
  fireEvent.blur(color);
  fireEvent.click(screen.getByRole("button", { name: "Remove Centre stripe" }));
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(screen.queryByRole("button", { name: "Remove Centre stripe" })).toBeNull();

  first.resolve({ design: design(1, "#ff0000", [stripe]) });
  await waitFor(() => expect(changes()).toHaveLength(2));
  expect(changes()[1]).toEqual({ baseRevision: 1, change: { type: "remove_layer", layerId: "stripe-1" } });
});

test("E4 a change that lost to another edit takes over the newest design and says so", async () => {
  const { createStage, shown } = fakeStage();
  let saves = 0;
  const { changes } = openPaintShop({
    [`POST ${CHANGES}`]: () => ++saves === 1
      ? Response.json({ error: "Stale", code: "stale_revision", design: design(5, "#00ff00") }, { status: 409 })
      : { design: design(6, "#123456") },
  }, createStage);
  const color = await baseColor();
  await carReady();
  setValue(color, "#ff0000");
  fireEvent.blur(color);
  expect(await screen.findByText(/changed somewhere else/)).toBeTruthy();
  await waitFor(() => expect(lastShown(shown).base.color).toBe("#00ff00"));

  setValue(color, "#123456");
  fireEvent.blur(color);
  await waitFor(() => expect(changes().at(-1)).toMatchObject({ baseRevision: 5 }));
});

test("a click on the car moves the selected layer to that point, a drag does not", async () => {
  const { createStage, shown } = fakeStage(new Vector3(1, 0.6, 1));
  const { changes } = openPaintShop({ [`POST ${CHANGES}`]: () => new Promise(() => {}) }, createStage);
  fireEvent.click(await screen.findByRole("button", { name: /^Centre stripe/ }));
  await carReady();
  const stage = screen.getByTestId("paint-stage");
  const press = { isPrimary: true, button: 0, clientX: 10, clientY: 10 };

  fireEvent.pointerDown(stage, press);
  fireEvent.pointerUp(stage, { ...press, clientX: 60 });
  expect(changes()).toEqual([]);

  fireEvent.pointerDown(stage, press);
  fireEvent.pointerUp(stage, press);
  await waitFor(() => expect(changes()).toHaveLength(1));
  const { placement } = lastShown(shown).layers[0]!;
  expect(placement).toMatchObject({ side: "right", height: 0.2 });
  expect(placement.x).toBeCloseTo(0.25);
  expect(placement.y).toBeCloseTo(0.5);
});

test("E1 without the game's car the page says so and still lists saved designs", async () => {
  const { createStage } = fakeStage();
  openPaintShop({ "GET /api/replay/evo-scene/car.glb": () => Response.json({ error: "No installed EVO car" }, { status: 404 }) }, createStage);
  expect(await screen.findByText(/was not found on this PC/)).toBeTruthy();
  expect(await screen.findByRole("option", { name: "Team colours" })).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "New design" }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Use in game" }).disabled).toBe(true);
});

test("E2 a car without a paint area is marked as unsupported", async () => {
  openPaintShop({ "GET /api/paint-shop/designs": { designs: [] } }, async () => undefined);
  expect(await screen.findByText(/cannot be painted/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Create design" })).toBeNull();
});

test.each([
  { garage: "empty", savedCars: [] },
  { garage: "without a version that takes liveries", savedCars: [savedCar(1, { takesLivery: false })] },
])("E8 with a garage that is $garage the dialog says which version to save", async ({ savedCars }) => {
  const { createStage } = fakeStage();
  openPaintShop({ [`GET ${SAVED_CARS}`]: { savedCars } }, createStage);
  await openExport();
  expect(await screen.findByText(/usually called Single Colour. Select Add to Garage/)).toBeTruthy();
  expect(screen.queryAllByRole<HTMLInputElement>("radio").map(({ disabled, checked }) => ({ disabled, checked }))).toEqual(savedCars.map(() => ({ disabled: true, checked: false })));
  expect((await exportButton()).disabled).toBe(true);
});

test("P6 saved cars that fail to load can be asked for again", async () => {
  const { createStage } = fakeStage();
  const second = Promise.withResolvers<object>();
  let reads = 0;
  openPaintShop({ [`GET ${SAVED_CARS}`]: () => ++reads === 1 ? Response.json({ error: "Broken" }, { status: 500 }) : second.promise }, createStage);
  await openExport();
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("status", { name: "Looking for your saved cars" })).toBeTruthy();
  second.resolve({ savedCars: [savedCar(1)] });
  expect((await screen.findByRole<HTMLInputElement>("radio")).checked).toBe(true);
});

test("E10 the newest car that can wear the design is chosen, and another livery on it is named", async () => {
  const { createStage } = fakeStage();
  openPaintShop({ [`GET ${SAVED_CARS}`]: { savedCars: [savedCar(3, { takesLivery: false }), savedCar(2, { otherLivery: "my-old-livery" }), savedCar(1)] } }, createStage);
  await openExport();
  const cars = await screen.findAllByRole<HTMLInputElement>("radio");
  expect(cars.map(({ checked }) => checked)).toEqual([false, true, false]);
  expect(cars.map(({ disabled }) => disabled)).toEqual([true, false, false]);
  expect(screen.getByText(/my-old-livery.*RaceIQ leaves it alone/)).toBeTruthy();

  fireEvent.click(cars[2]!);
  expect(screen.queryByText(/my-old-livery/)).toBeNull();
});

test("P6 an export saves the last edit first, then sends the chosen car with that revision and paint", async () => {
  const { createStage } = fakeStage();
  const save = Promise.withResolvers<object>();
  const { changes, exports } = openPaintShop({
    [`GET ${SAVED_CARS}`]: { savedCars: [savedCar(2), savedCar(1)] },
    [`POST ${CHANGES}`]: () => save.promise,
    [`POST ${EXPORT}`]: () => Response.json({ folder: "raceiq-1" }, { status: 201 }),
  }, createStage);
  setValue(await baseColor(), "#0000ff");
  await openExport();
  fireEvent.click((await screen.findAllByRole("radio"))[1]!);
  fireEvent.click(await exportButton());
  expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Exporting…" })).disabled).toBe(true);
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(exports()).toEqual([]);

  save.resolve({ design: design(7, "#0000ff", [stripe]) });
  expect(await screen.findByText(/Restart the game/)).toBeTruthy();
  const [sent] = exports();
  expect(exports()).toHaveLength(1);
  expect([sent!.get("savedCarId"), sent!.get("revision")]).toEqual([savedCar(1).id, "7"]);
  const sheets = ["color", "roughness", "metalness", "clearcoat"].map((sheet) => sent!.get(sheet) as File);
  expect(sheets.map(({ name }) => name)).toEqual(["EXT_Skin_C.png", "EXT_Skin_R.png", "EXT_Skin_M.png", "EXT_Skin_CC.png"]);
  expect(await sheets[0]!.text()).toBe("#0000ff");
});

test("P6 an edit that cannot be saved stops the export", async () => {
  const { createStage } = fakeStage();
  const { exports } = openPaintShop({
    [`GET ${SAVED_CARS}`]: { savedCars: [savedCar(1)] },
    [`POST ${CHANGES}`]: () => Response.json({ error: "Stale", code: "stale_revision", design: design(5, "#00ff00") }, { status: 409 }),
  }, createStage);
  setValue(await baseColor(), "#0000ff");
  await openExport();
  await screen.findByRole("radio");
  fireEvent.click(await exportButton());
  expect(await screen.findByText(/it was not exported/)).toBeTruthy();
  expect(exports()).toEqual([]);
});

test("P6 a refused export says why and can be tried again", async () => {
  const { createStage } = fakeStage();
  openPaintShop({
    [`GET ${SAVED_CARS}`]: { savedCars: [savedCar(1)] },
    [`POST ${EXPORT}`]: () => Response.json({ error: "Disk full", code: "export_failed" }, { status: 503 }),
  }, createStage);
  await openExport();
  await screen.findByRole("radio");
  fireEvent.click(await exportButton());
  expect((await screen.findByRole("alert")).textContent).toMatch(/could not be written/);
  expect((await exportButton()).disabled).toBe(false);
});
