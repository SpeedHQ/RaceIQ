import { createPaintShopRoutes, type PaintShopRoutes } from "../../server";
import type { ChangeResult, PaintChange, PaintDesign, PaintError } from "../../contracts";
import { syntheticCarGlb } from "./synthetic-car";

type Overrides = NonNullable<Parameters<typeof createPaintShopRoutes>[0]>;

/** The cars the synthetic game has installed; any other id is missing. */
const CARS: Record<string, () => Uint8Array> = {
  box: () => syntheticCarGlb(),
  unpaintable: () => syntheticCarGlb({ paintable: false }),
  repeating: () => syntheticCarGlb({ repeatsSheet: true }),
};
const installed: Overrides["loadCarGlb"] = async carId => CARS[carId]?.();

export const withGame = (overrides: Overrides = {}) => createPaintShopRoutes({ loadCarGlb: installed, ...overrides });
export const withoutGame = () => createPaintShopRoutes({ loadCarGlb: async () => undefined });

export const postJson = (app: PaintShopRoutes, path: string, body: unknown) => app.request(`/api/paint-shop${path}`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

export async function newDesign(app: PaintShopRoutes, carId = "box", name = "Team car") {
  return await (await postJson(app, "/designs", { carId, name })).json() as PaintDesign;
}

export async function readDesign(app: PaintShopRoutes, id: string) {
  return await (await app.request(`/api/paint-shop/designs/${id}`)).json() as PaintDesign;
}

/** Sends one change and returns its status with the result or the refusal. */
export async function sendChange(app: PaintShopRoutes, { id, revision }: Pick<PaintDesign, "id" | "revision">, change: PaintChange | Record<string, unknown>) {
  const response = await postJson(app, `/designs/${id}/changes`, { baseRevision: revision, change });
  return { status: response.status, body: await response.json() as ChangeResult & PaintError };
}

export const sponsor = (placement: object = {}) => ({
  kind: "text", name: "Sponsor", text: "RACEIQ", color: "#ffffff",
  placement: { side: "left", x: 0.4, y: 0.5, width: 1, height: 0.3, ...placement },
});
