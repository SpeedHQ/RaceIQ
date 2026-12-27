/**
 * Tune, setup-file and experiment routes.
 *
 *   - tunes/                  — /api/tunes CRUD, setup-files, place-setup,
 *                               import(-file), clone, duplicate, auto
 *   - experiments/            — /api/experiments lifecycle, versions, laps,
 *                               history, comparison, trailing :id GET/PATCH
 *   - tune-catalog-routes.ts  — /api/catalog/tunes, community refresh,
 *                               laptimes, tune-assignments, /api/laps/:id/tune
 *
 * The Setup Engineer chat routes (/api/experiments/:id/chat, /api/laps/:id/issues,
 * /api/live-analysis) stay in the backend app with the Mastra agents they drive.
 *
 * Mount order keeps literal routes (e.g. /api/tunes/setup-files) matching before
 * param routes (/api/tunes/:id). The `.route("/", …)` chain keeps the combined
 * type flowing for Hono RPC client inference.
 */
import { Hono } from "hono";
import { createExperimentRoutes } from "./experiments/index";
import type { SetupsServerServices } from "./services";
import { tuneCatalogRoutes } from "./tune-catalog-routes";
import { createTuneCrudRoutes } from "./tunes/index";

export const createSetupsRoutes = (services: SetupsServerServices) => new Hono()
  .route("/", createTuneCrudRoutes(services))
  .route("/", createExperimentRoutes(services))
  .route("/", tuneCatalogRoutes);

export type SetupsRoutes = ReturnType<typeof createSetupsRoutes>;

export type { SetupsServerServices } from "./services";
export { parseTuneRow } from "./tune-shared";
export type { AccGameId, GuardedSetup } from "./services";
