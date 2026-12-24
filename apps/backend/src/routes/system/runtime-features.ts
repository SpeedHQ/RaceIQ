import { Hono } from "hono";
import { featureFlags } from "@raceiq/runtime-config/feature-flags";

export function createRuntimeFeaturesRoutes(): Hono {
  return new Hono().get("/api/runtime/features", (c) => c.json(featureFlags()));
}
