import { Hono } from "hono";
import type { SetupsServerServices } from "../services";
import { createExperimentDetailRoutes, createExperimentLifecycleRoutes } from "./lifecycle-routes";
import { createExperimentVersionRoutes, experimentHeadRoutes } from "./version-routes";
import { createExperimentLapAnalysisRoutes, experimentLapRoutes } from "./lap-routes";
import { syncOpenRun } from "@raceiq/backend-core/experiments/run-service";
import { experimentRunRoutes } from "./run-routes";
import { createSetupCandidateRoutes } from "./setup-candidate-routes";
import { experimentHistoryRoutes } from "./history-routes";
import { createExperimentComparisonRoutes } from "./comparison-routes";
import { experimentSummaryRoutes } from "./summary-routes";

export const createExperimentRoutes = (services: SetupsServerServices) => new Hono()
  .use("/api/experiments/*", async (c, next) => {
    await next();
    if (c.req.method !== "GET") await syncOpenRun();
  })
  .route("/", experimentRunRoutes)
  .route("/", createSetupCandidateRoutes(services))
  .route("/", createExperimentLifecycleRoutes(services))
  .route("/", createExperimentVersionRoutes(services))
  .route("/", experimentLapRoutes)
  .route("/", experimentHeadRoutes)
  .route("/", experimentHistoryRoutes)
  .route("/", createExperimentLapAnalysisRoutes(services))
  .route("/", createExperimentComparisonRoutes(services))
  .route("/", experimentSummaryRoutes)
  .route("/", createExperimentDetailRoutes(services));
