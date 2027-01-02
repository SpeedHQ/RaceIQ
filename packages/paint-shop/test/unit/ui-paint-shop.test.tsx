import { answerRequests, controlLabels, fireEvent, renderWithQueries, screen, testQueryClient, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider, useParams } from "@tanstack/react-router";
import { Vector3 } from "three";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import type { DesignSummary, PaintDesign, PaintDocument, PaintLayer, SavedCar } from "../../contracts";
import { PaintShopEditor } from "../../ui/PaintShopEditor";
import { PaintShopGallery } from "../../ui/PaintShopGallery";
import type { CreatePaintStage } from "../../ui/useCarStage";
import { fakeStage } from "../support/ui-stage";

afterEach(() => { mock.restore(); });

const CAR = "ks_test_gt3";
const CHANGES = "/api/paint-shop/designs/design-1/changes";
const PREVIEW = "/api/paint-shop/designs/design-1/preview";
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

const summary = (changes: Partial<DesignSummary> = {}): DesignSummary => ({
  id: "design-1", carId: CAR, name: "Team colours", updatedAt: "2026-01-01T00:00:00.000Z", previewRevision: null, ...changes,
});

type Routes = Parameters<typeof answerRequests>[0];

function openPaintShop(routes: Routes, createStage: CreatePaintStage, path = "/ac-evo/paint-shop/design-1") {
  const calls = answerRequests({
    "GET /api/ac-evo/cars": [{ id: CAR, name: "Test GT3", imageModel: "test_gt3" }],
    "GET /api/paint-shop/gallery": { designs: [summary()] },
    "GET /api/paint-shop/designs/design-1": design(0, "#ffffff", [stripe]),
    "GET /api/paint-shop/designs/design-1/chat": { messages: [] },
    "GET /api/replay/evo-scene/car.glb": () => new Response(new ArrayBuffer(8)),
    ...routes,
  });
  function EditorRoute() {
    const { designId } = useParams({ strict: false }) as { designId: string };
    return <PaintShopEditor designId={designId} createStage={createStage} />;
  }
  const root = createRootRoute({ component: () => <ControlLabelsProvider labels={controlLabels}><Outlet /></ControlLabelsProvider> });
  const gallery = createRoute({ getParentRoute: () => root, path: "/ac-evo/paint-shop", component: () => <PaintShopGallery /> });
  const editor = createRoute({ getParentRoute: () => root, path: "/ac-evo/paint-shop/$designId", component: EditorRoute });
  const router = createRouter({ routeTree: root.addChildren([gallery, editor]), history: createMemoryHistory({ initialEntries: [path] }) });
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
  renderWithQueries(<RouterProvider router={router as never} />, queryClient);
  const sent = (method: string, route: string) => calls.filter((call) => call.method === method && call.path === route);
  return {
    sent,
    changes: () => sent("POST", CHANGES).map(({ body }) => body),
    exports: () => sent("POST", EXPORT).map(({ body }) => body as FormData),
    pictures: () => sent("PUT", PREVIEW).map(({ body }) => body as FormData),
  };
}

const openGallery = (routes: Routes = {}, createStage = fakeStage().createStage) => openPaintShop(routes, createStage, "/ac-evo/paint-shop");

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

test("P12 a click on the car moves the selected layer to that point, a drag does not", async () => {
  const { createStage, shown } = fakeStage(new Vector3(1, 0.6, 1));
  const { changes } = openPaintShop({ [`POST ${CHANGES}`]: () => new Promise(() => {}) }, createStage);
  fireEvent.click(await screen.findByRole("button", { name: /^Centre stripe/ }));
  await carReady();
  const stage = screen.getByTestId("paint-stage");
  const press = { isPrimary: true, button: 0, clientX: 10, clientY: 10 };

  fireEvent.pointerDown(stage, press);
  fireEvent.pointerMove(stage, { ...press, clientX: 60 });
  fireEvent.pointerMove(stage, press);
  fireEvent.pointerUp(stage, press);
  expect(changes()).toEqual([]);

  fireEvent.pointerDown(stage, press);
  fireEvent.pointerUp(stage, press);
  await waitFor(() => expect(changes()).toHaveLength(1));
  const { placement } = lastShown(shown).layers[0]!;
  expect(placement).toMatchObject({ side: "right", height: 0.2 });
  expect(placement.x).toBeCloseTo(0.25);
  expect(placement.y).toBeCloseTo(0.5);
});

test("P12 a new layer goes on the side in view when it is added, and the arrow keys turn the car", async () => {
  const { createStage, turns, camera } = fakeStage();
  const { changes } = openPaintShop({ [`POST ${CHANGES}`]: () => new Promise(() => {}) }, createStage);
  await screen.findByRole("heading", { name: "Team colours" });
  await carReady();
  const stage = screen.getByRole("application", { name: "Car" });
  expect(fireEvent.keyDown(stage, { key: "ArrowLeft" })).toBe(false);
  expect(fireEvent.keyDown(stage, { key: "Tab" })).toBe(true);
  expect(fireEvent.keyDown(stage, { key: "ArrowLeft", altKey: true })).toBe(true);
  expect(turns).toHaveLength(1);
  expect(turns[0]![0]).toBeGreaterThan(0);

  camera.facing = "rear";
  fireEvent.click(screen.getByRole("button", { name: "Stripe" }));
  await waitFor(() => expect(changes()).toMatchObject([{ change: { type: "add_layer", layer: { placement: { side: "rear" } } } }]));
});

test("E1 without the game's car the editor says so and base paint can still be changed", async () => {
  const { createStage } = fakeStage();
  openPaintShop({ "GET /api/replay/evo-scene/car.glb": () => Response.json({ error: "No installed EVO car" }, { status: 404 }) }, createStage);
  expect(await screen.findByText(/was not found on this PC/)).toBeTruthy();
  expect(await baseColor()).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Stripe" }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Use in game" }).disabled).toBe(true);
});

test("E2 a car without a paint area is marked as unsupported", async () => {
  openPaintShop({}, async () => undefined);
  expect(await screen.findByText(/cannot be painted/)).toBeTruthy();
});

test("E13 a design that no longer exists says so and links to the gallery", async () => {
  openPaintShop({
    "GET /api/paint-shop/designs/design-1": () => Response.json({ error: "Gone", code: "design_not_found" }, { status: 404 }),
  }, fakeStage().createStage);
  expect((await screen.findByRole("alert")).textContent).toBe("This design no longer exists.");
  fireEvent.click(screen.getByRole("link", { name: "All designs" }));
  expect(await screen.findByRole("link", { name: /Team colours/ })).toBeTruthy();
});

test("P10 the gallery shows every design as a picture card without loading a car, and a card opens its design", async () => {
  const { sent } = openGallery({
    "GET /api/paint-shop/gallery": { designs: [summary({ previewRevision: 4 }), summary({ id: "design-2", name: "Endurance" }), summary({ id: "design-3", name: "Unknown", carId: "gone" })] },
  });
  const card = (name: RegExp) => screen.findByRole("link", { name });
  const source = async (name: RegExp) => (await card(name)).querySelector("img")?.getAttribute("src");
  expect((await card(/Team colours/)).getAttribute("href")).toBe("/ac-evo/paint-shop/design-1");
  await waitFor(async () => expect(await source(/Endurance/)).toBe("/game-images/ac-evo/cars/ac-evo-test_gt3.png"));
  expect(await source(/Team colours/)).toBe("/api/paint-shop/designs/design-1/preview?revision=4");
  const car = screen.getByRole("region", { name: "Test GT3" });
  expect(within(car).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/ac-evo/paint-shop/design-1", "/ac-evo/paint-shop/design-2"]);
  expect(within(screen.getByRole("region", { name: "gone" })).queryByRole("button", { name: /^New design/ })).toBeNull();
  expect(await source(/Unknown/)).toBeUndefined();

  fireEvent.error((await card(/Team colours/)).querySelector("img")!);
  expect(await source(/Team colours/)).toBe("/game-images/ac-evo/cars/ac-evo-test_gt3.png");
  expect(sent("GET", "/api/replay/evo-scene/car.glb")).toEqual([]);

  fireEvent.click(await card(/Team colours/));
  expect(await screen.findByRole("heading", { name: "Team colours" })).toBeTruthy();
  await carReady();
});

test("P10 designs can be searched and narrowed to one car, which can get another design", async () => {
  openGallery({
    "GET /api/ac-evo/cars": [{ id: CAR, name: "Test GT3", imageModel: null }, { id: "ks_other", name: "Other GT4", imageModel: null }],
    "GET /api/paint-shop/gallery": { designs: [summary(), summary({ id: "design-2", name: "Endurance", carId: "ks_other" })] },
  });
  const shown = () => screen.queryAllByRole("link").map((link) => link.getAttribute("href")!.split("/").at(-1));
  await screen.findByRole("region", { name: "Other GT4" });
  const search = screen.getByRole("searchbox", { name: "Search designs" });
  fireEvent.change(search, { target: { value: "gt4" } });
  expect(shown()).toEqual(["design-2"]);
  fireEvent.change(search, { target: { value: "nothing" } });
  expect(screen.getByRole("status").textContent).toBe("No design matches this search.");
  fireEvent.change(search, { target: { value: "" } });

  fireEvent.click(screen.getByRole("combobox", { name: "Car" }));
  fireEvent.click(await screen.findByRole("option", { name: "Test GT3" }));
  await waitFor(() => expect(shown()).toEqual(["design-1"]));
  fireEvent.click(screen.getByRole("button", { name: "New design for Test GT3" }));
  const form = within(await screen.findByRole("dialog", { name: "New design" }));
  expect(form.getByRole<HTMLInputElement>("combobox", { name: "Car" }).value).toBe("Test GT3");
  expect(form.getByRole<HTMLButtonElement>("button", { name: "Create design" }).disabled).toBe(false);
});

test("P10 the guide tells an unpainted driver how to get a design into the game", async () => {
  openGallery({ "GET /api/paint-shop/gallery": { designs: [] } });
  fireEvent.click(await screen.findByRole("button", { name: "Guide" }));
  const steps = within(await screen.findByRole("dialog", { name: "How to use the Paint Shop" })).getAllByRole("listitem");
  expect(steps).toHaveLength(5);
  expect(steps[3]!.textContent).toContain("choose Use in game. Pick the saved car, then choose Export.");
});

test("P10 a design is deleted only after the driver confirms", async () => {
  let designs = [summary()];
  const { sent } = openGallery({
    "GET /api/paint-shop/gallery": () => ({ designs }),
    "DELETE /api/paint-shop/designs/design-1": () => { designs = []; return new Response(null, { status: 204 }); },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Delete Team colours" }));
  expect(sent("DELETE", "/api/paint-shop/designs/design-1")).toEqual([]);
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  expect(await screen.findByText("No designs yet")).toBeTruthy();
});

test("E16 an empty gallery offers a new design, which opens once the server accepts it", async () => {
  let tries = 0;
  const { sent } = openGallery({
    "GET /api/paint-shop/gallery": { designs: [] },
    "POST /api/paint-shop/designs": () => ++tries === 1
      ? Response.json({ error: "No paint", code: "car_not_paintable" }, { status: 422 })
      : Response.json(design(0, "#ffffff"), { status: 201 }),
  });
  expect(await screen.findByText("No designs yet")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "New design" }));
  const create = await screen.findByRole<HTMLButtonElement>("button", { name: "Create design" });
  expect(create.disabled).toBe(true);
  const car = screen.getByRole<HTMLInputElement>("combobox", { name: "Car" });
  await waitFor(() => expect(car.disabled).toBe(false));
  fireEvent.click(car);
  fireEvent.click(await screen.findByRole("option", { name: "Test GT3" }));
  fireEvent.click(create);
  expect((await screen.findByRole("alert")).textContent).toMatch(/cannot be painted/);

  fireEvent.click(create);
  expect(await screen.findByRole("heading", { name: "Team colours" })).toBeTruthy();
  expect(sent("POST", "/api/paint-shop/designs").map(({ body }) => body).at(-1)).toEqual({ carId: CAR, name: "Design 1" });
});

test("a gallery that fails to load can be asked for again", async () => {
  let reads = 0;
  openGallery({ "GET /api/paint-shop/gallery": () => ++reads === 1 ? Response.json({ error: "Broken" }, { status: 500 }) : { designs: [summary()] } });
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("link", { name: /Team colours/ })).toBeTruthy();
});

const PICTURE_WAIT = { timeout: 3_000 };

test("P11 a saved edit is photographed with its revision, and a move that is not saved yet is not", async () => {
  const { createStage } = fakeStage();
  const save = Promise.withResolvers<object>();
  const { pictures } = openPaintShop({
    [`POST ${CHANGES}`]: () => save.promise,
    [`PUT ${PREVIEW}`]: () => new Response(null, { status: 204 }),
  }, createStage);
  const color = await baseColor();
  await carReady();
  await waitFor(() => expect(pictures()).toHaveLength(1), PICTURE_WAIT);

  setValue(color, "#0000ff");
  fireEvent.blur(color);
  await Bun.sleep(600);
  expect(pictures()).toHaveLength(1);

  save.resolve({ design: design(1, "#0000ff", [stripe]) });
  await waitFor(() => expect(pictures()).toHaveLength(2), PICTURE_WAIT);
  expect(pictures().map((form) => form.get("revision"))).toEqual(["0", "1"]);
  expect(await Promise.all(pictures().map((form) => (form.get("file") as File).text()))).toEqual(["#ffffff", "#0000ff"]);
});

test("P11, E12 leaving right after an edit still saves it, and the gallery shows its picture", async () => {
  const { createStage } = fakeStage();
  let previewRevision: number | null = null;
  const { changes, pictures } = openPaintShop({
    "GET /api/paint-shop/gallery": () => ({ designs: [summary({ previewRevision })] }),
    [`POST ${CHANGES}`]: { design: design(1, "#0000ff", [stripe]) },
    [`PUT ${PREVIEW}`]: ({ body }) => { previewRevision = Number((body as FormData).get("revision")); return new Response(null, { status: 204 }); },
  }, createStage);
  const color = await baseColor();
  await carReady();
  setValue(color, "#0000ff");
  fireEvent.click(screen.getByRole("link", { name: "All designs" }));

  const card = await screen.findByRole("link", { name: /Team colours/ });
  await waitFor(() => expect(card.querySelector("img")?.getAttribute("src")).toBe(`${PREVIEW}?revision=1`), PICTURE_WAIT);
  expect(changes()).toHaveLength(1);
  expect(await (pictures().at(-1)!.get("file") as File).text()).toBe("#0000ff");
});

test("P11, E12 paint the AI adds after the driver left is photographed when it is done", async () => {
  const { createStage } = fakeStage();
  let newest = design(0, "#ffffff", [stripe]);
  let answering = true;
  const { pictures } = openPaintShop({
    "GET /api/paint-shop/designs/design-1": () => newest,
    "GET /api/paint-shop/designs/design-1/chat": () => ({ messages: [], answering }),
  }, createStage);
  await baseColor();
  await carReady();
  fireEvent.click(screen.getByRole("link", { name: "All designs" }));
  await waitFor(() => expect(pictures()).toHaveLength(1), PICTURE_WAIT);

  newest = design(2, "#00ff00", [stripe]);
  answering = false;
  await waitFor(() => expect(pictures().at(-1)!.get("revision")).toBe("2"), PICTURE_WAIT);
});

test("E12 an edit made before the car has loaded is photographed after leaving", async () => {
  const { createStage } = fakeStage();
  const car = Promise.withResolvers<Response>();
  let newest = design(0, "#ffffff", [stripe]);
  const { changes, pictures } = openPaintShop({
    "GET /api/paint-shop/designs/design-1": () => newest,
    "GET /api/replay/evo-scene/car.glb": () => car.promise,
    [`POST ${CHANGES}`]: () => { newest = design(1, "#0000ff", [stripe]); return { design: newest }; },
  }, createStage);
  setValue(await baseColor(), "#0000ff");
  fireEvent.click(screen.getByRole("link", { name: "All designs" }));
  await waitFor(() => expect(changes()).toHaveLength(1));
  car.resolve(new Response(new ArrayBuffer(8)));
  await waitFor(() => expect(pictures().at(-1)?.get("revision")).toBe("1"), PICTURE_WAIT);
});

test.each([
  { trouble: "taken", works: false, sent: 0 },
  { trouble: "uploaded", works: true, sent: 1 },
])("E15 a picture that cannot be $trouble leaves editing alone", async ({ works, sent }) => {
  const { createStage, camera } = fakeStage();
  camera.works = works;
  const { changes, pictures } = openPaintShop({
    [`POST ${CHANGES}`]: { design: design(1, "#0000ff", [stripe]) },
    [`PUT ${PREVIEW}`]: () => Response.json({ error: "Disk full" }, { status: 500 }),
  }, createStage);
  const color = await baseColor();
  await carReady();
  await Bun.sleep(600);
  expect(pictures()).toHaveLength(sent);
  setValue(color, "#0000ff");
  fireEvent.blur(color);
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText(/did not work/)).toBeNull();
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
