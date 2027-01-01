import { Effect } from "effect";
import type { ChangeResult, PaintChange } from "../contracts";
import { applyPaintChange } from "./apply-change";
import type { PaintFailure } from "./failure";
import { createPaintedCars, loadInstalledCarGlb, type CarGlbLoader } from "./painted-car";
import { insertDesign, readDesign, requireAsset, saveRevision, staleRevision } from "./store";
import { paintZones } from "./zones";

function usedAsset(change: PaintChange): string | undefined {
  if (change.type === "add_layer" && change.layer.kind === "image") return change.layer.assetId;
  return change.type === "update_layer" ? change.patch.assetId : undefined;
}

/** What the routes and the AI's tools share: designs, and the cars they are painted on. */
export function createPaintShop(loadCarGlb: CarGlbLoader = loadInstalledCarGlb) {
  const paintedCar = createPaintedCars(loadCarGlb);

  function carFor(change: PaintChange, carId: string) {
    if (change.type === "add_layer" || change.type === "update_layer" && change.patch.placement) return paintedCar(carId);
    return change.type === "update_layer" ? paintedCar(carId).pipe(Effect.catch(() => Effect.succeed(undefined))) : Effect.succeed(undefined);
  }

  const change = (designId: string, edit: PaintChange, baseRevision?: number): Effect.Effect<ChangeResult, PaintFailure> => Effect.gen(function* () {
    const current = yield* readDesign(designId);
    if (baseRevision !== undefined && baseRevision !== current.design.revision) return yield* staleRevision(current.design);
    const assetId = usedAsset(edit);
    if (assetId) yield* requireAsset(assetId);
    const { layer, feedback, ...next } = yield* applyPaintChange(current, edit, yield* carFor(edit, current.design.carId));
    return { design: yield* saveRevision(current, next), ...(layer && { layer }), ...(feedback && { feedback }) };
  });

  return {
    createDesign: (carId: string, name: string) => paintedCar(carId).pipe(Effect.andThen(insertDesign(carId, name))),
    change,
    /** Applies a change to whatever the design is by the time it is saved. */
    changeLatest: (designId: string, edit: PaintChange) =>
      change(designId, edit).pipe(Effect.retry({ while: failure => failure.code === "stale_revision" })),
    zones: (designId: string) => Effect.gen(function* () {
      const { design } = yield* readDesign(designId);
      const { surface } = yield* paintedCar(design.carId);
      return paintZones(surface);
    }),
  };
}

export type PaintShop = ReturnType<typeof createPaintShop>;
