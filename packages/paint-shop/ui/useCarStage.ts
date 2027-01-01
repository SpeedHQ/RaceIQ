import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { createPaintStage, type PaintStage } from "./painter/paint-stage";
import { loadCarModel, PaintRequestError } from "./rpc";

export type CreatePaintStage = typeof createPaintStage;
type CarState = { status: "none" | "loading" | "missing" | "unsupported" | "failed"; stage?: undefined } | { status: "ready"; stage: PaintStage };

export type CarStageHandle = CarState & {
  setHost: Dispatch<SetStateAction<HTMLDivElement | null>>;
  retry(): void;
};

/** Loads the installed car into the element given to `setHost`. */
export function useCarStage(carId: string | null, createStage: CreatePaintStage): CarStageHandle {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ carId: string; car: CarState }>();

  useEffect(() => {
    if (!carId || !host) return;
    const request = new AbortController();
    let stage: PaintStage | undefined;
    const finish = (car: CarState) => { if (!request.signal.aborted) setLoaded({ carId, car }); };
    finish({ status: "loading" });
    const load = async () => {
      const glb = await loadCarModel(carId, request.signal);
      if (request.signal.aborted) return;
      const created = await createStage(host, glb);
      if (request.signal.aborted) created?.dispose();
      else stage = created;
      finish(created ? { status: "ready", stage: created } : { status: "unsupported" });
    };
    load().catch((error: unknown) => finish({ status: error instanceof PaintRequestError && error.status === 404 ? "missing" : "failed" }));
    return () => {
      request.abort();
      setLoaded(undefined);
      stage?.dispose();
    };
  }, [carId, host, createStage, attempt]);

  const car: CarState = !carId ? { status: "none" } : loaded?.carId === carId ? loaded.car : { status: "loading" };
  return { ...car, setHost, retry: () => setAttempt((count) => count + 1) };
}
