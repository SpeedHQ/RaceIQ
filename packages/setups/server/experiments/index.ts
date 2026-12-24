import { Hono } from "hono";
import type { SetupsServerServices } from "../services";
import { experimentDetailRoutes, experimentLifecycleRoutes } from "./lifecycle-routes";
import { createExperimentVersionRoutes, experimentHeadRoutes } from "./version-routes";
import { createExperimentLapAnalysisRoutes, experimentLapRoutes } from "./lap-routes";
import { experimentHistoryRoutes } from "./history-routes";
import { createExperimentComparisonRoutes } from "./comparison-routes";

export const createExperimentRoutes = (services: SetupsServerServices) => new Hono()
  .route("/", experimentLifecycleRoutes)
  .route("/", createExperimentVersionRoutes(services))
  .route("/", experimentLapRoutes)
  .route("/", experimentHeadRoutes)
  .route("/", experimentHistoryRoutes)
  .route("/", createExperimentLapAnalysisRoutes(services))
  .route("/", createExperimentComparisonRoutes(services))
  .route("/", experimentDetailRoutes);
