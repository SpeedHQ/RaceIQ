import { Hono } from "hono";
import { createRuntimeFeaturesRoutes } from "./runtime-features";

import { assetPacks } from "../../runtime/asset-packs";
import { createUpdateRoutes } from "./update-routes";
import { telemetryHistoryRoutes } from "./telemetry-history-routes";
import { diagnosticsRoutes } from "./diagnostics-routes";
import { storageRoutes } from "./storage-routes";

export const miscRoutes = new Hono()
  .route("/", createRuntimeFeaturesRoutes())
  .route("/", createUpdateRoutes(assetPacks))
  .route("/", telemetryHistoryRoutes)
  .route("/", diagnosticsRoutes)
  .route("/", storageRoutes);
