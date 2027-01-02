import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { GalleryPicture } from "./gallery-picture";
import { createPaintStage, type PaintStage } from "./painter/paint-stage";
import { loadCarModel, PaintRequestError } from "./rpc";

export type CreatePaintStage = typeof createPaintStage;
type CarState = { status: "loading" | "missing" | "unsupported" | "failed"; stage?: undefined } | { status: "ready"; stage: PaintStage };

export type CarStageHandle = CarState & {
  setHost: Dispatch<SetStateAction<HTMLDivElement | null>>;
  retry(): void;
};

/** Loads the installed car into the element given to `setHost`. A car the driver left stays alive until its gallery picture is done. */
export function useCarStage(carId: string, createStage: CreatePaintStage, picture: Pick<GalleryPicture, "finish" | "outdated">): CarStageHandle {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ carId: string; car: CarState }>();

  useEffect(() => {
    if (!host) return;
    const request = new AbortController();
    let stage: PaintStage | undefined;
    let left = false;
    const finish = (car: CarState) => { if (!left) setLoaded({ carId, car }); };
    const leave = (created: PaintStage) => picture.finish(created).finally(() => created.dispose());
    finish({ status: "loading" });
    const load = async () => {
      const glb = await loadCarModel(carId, request.signal);
      if (request.signal.aborted) return;
      const created = await createStage(host, glb);
      if (left) {
        if (created) await leave(created);
        return;
      }
      stage = created;
      finish(created ? { status: "ready", stage: created } : { status: "unsupported" });
    };
    load().catch((error: unknown) => finish({ status: error instanceof PaintRequestError && error.status === 404 ? "missing" : "failed" }));
    return () => {
      left = true;
      setLoaded(undefined);
      if (stage) void leave(stage);
      else if (!picture.outdated()) request.abort();
    };
  }, [carId, host, createStage, picture, attempt]);

  const car: CarState = loaded?.carId === carId ? loaded.car : { status: "loading" };
  return { ...car, setHost, retry: () => setAttempt((count) => count + 1) };
}
