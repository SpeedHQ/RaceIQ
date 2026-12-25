import { Hono } from "hono";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";

export function createRuntimeFeaturesRoutes(): Hono {
  return new Hono().get("/api/runtime/features", (c) => c.json(featureFlags()));
}
