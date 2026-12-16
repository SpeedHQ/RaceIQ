import { Hono } from "hono";
import { createRuntimeFeaturesRoutes } from "./runtime-features";

import { updateRoutes } from "./update-routes";
import { telemetryHistoryRoutes } from "./telemetry-history-routes";
import { diagnosticsRoutes } from "./diagnostics-routes";
import { storageRoutes } from "./storage-routes";

export const miscRoutes = new Hono()
  .route("/", createRuntimeFeaturesRoutes())
  .route("/", updateRoutes)
  .route("/", telemetryHistoryRoutes)
  .route("/", diagnosticsRoutes)
  .route("/", storageRoutes);
