import { answerRequests, controlLabels, fireEvent, renderWithQueries, screen, testQueryClient, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { useState } from "react";
import { Vector3 } from "three";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import type { PaintDesign, PaintDocument, PaintLayer } from "../../contracts";
import { PaintShopPage, type PaintShopSelection } from "../../ui/PaintShopPage";
import type { CreatePaintStage } from "../../ui/useCarStage";
import { fakeStage } from "../support/ui-stage";

afterEach(() => { mock.restore(); });

const CAR = "ks_test_gt3";
const CHANGES = "/api/paint-shop/designs/design-1/changes";

const stripe: PaintLayer = {
  id: "stripe-1", kind: "stripe", name: "Centre stripe", color: "#ffffff", opacity: 1, finish: "gloss",
  placement: { side: "left", x: 0.5, y: 0.5, width: 1, height: 0.2, rotation: 0, mirror: "none" },
};

const design = (revision: number, color: string, layers: PaintLayer[] = []): PaintDesign => ({
  id: "design-1", carId: CAR, name: "Team colours", revision, canUndo: revision > 0,
  document: { base: { color, finish: "gloss" }, layers }, updatedAt: "2026-01-01T00:00:00.000Z",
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
  return { changes: () => calls.filter(({ method, path }) => method === "POST" && path === CHANGES).map(({ body }) => body) };
}

function setValue(field: HTMLElement, value: string) {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value } });
  fireEvent.keyUp(field);
}

const carReady = () => waitFor(() => expect(screen.getByTestId("paint-stage").dataset.status).toBe("ready"));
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
});

test("E2 a car without a paint area is marked as unsupported", async () => {
  openPaintShop({ "GET /api/paint-shop/designs": { designs: [] } }, async () => undefined);
  expect(await screen.findByText(/cannot be painted/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Create design" })).toBeNull();
});
