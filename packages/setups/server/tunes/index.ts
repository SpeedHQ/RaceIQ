import { Hono } from "hono";

import type { SetupsServerServices } from "../services";
import { createTuneAutoRoutes } from "./auto-routes";
import { createTuneResourceRoutes } from "./resource-routes";
import { createTuneSetupFileRoutes } from "./setup-file-routes";

// Static setup-file GET routes must be registered before /api/tunes/:id.
export const createTuneCrudRoutes = (services: SetupsServerServices) => new Hono()
  .route("/", createTuneSetupFileRoutes(services))
  .route("/", createTuneResourceRoutes(services))
  .route("/", createTuneAutoRoutes(services));
