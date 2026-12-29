const MAX_BYTES = 256 * 1024 * 1024;

type BuildCar = (model: string, full: boolean) => Promise<ArrayBuffer | null>;

interface CarModel {
  glb: Promise<ArrayBuffer | null>;
  /** 0 while the car is being built. */
  bytes: number;
}

/**
 * Keeps the cars built from one installation; requests for a car that is being built share its build.
 * Cars are built one at a time, so they cannot take every pool worker from the replay scenes.
 * Over `maxBytes`, the least recently used cars are dropped, but never the one just built.
 */
export function createEvoCarModels(build: BuildCar, maxBytes = MAX_BYTES): BuildCar {
  /** Ordered from least to most recently used. */
  const models = new Map<string, CarModel>();
  let bytes = 0;
  let lastBuild: Promise<unknown> = Promise.resolve();

  function trim(built: CarModel): void {
    for (const [key, model] of models) {
      if (bytes <= maxBytes) return;
      if (model === built || !model.bytes) continue;
      models.delete(key);
      bytes -= model.bytes;
    }
  }

  return async (model, full) => {
    const key = `${model}:${full}`;
    const known = models.get(key);
    if (known) {
      models.delete(key);
      models.set(key, known);
      return known.glb;
    }
    const pending = lastBuild.then(() => build(model, full));
    lastBuild = pending.catch(() => {});
    const entry: CarModel = { glb: pending, bytes: 0 };
    models.set(key, entry);
    try {
      const glb = await entry.glb;
      if (glb) {
        entry.bytes = glb.byteLength;
        bytes += entry.bytes;
        trim(entry);
      } else models.delete(key);
      return glb;
    } catch (error) {
      models.delete(key);
      throw error;
    }
  };
}
