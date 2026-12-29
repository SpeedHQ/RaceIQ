import { zValidator } from "@hono/zod-validator";
import {
  assignRunLaps,
  confirmRunSetup,
  endRun,
  ExperimentRunError,
  getOpenRunView,
  resumeRun,
  startRun,
} from "@raceiq/backend-core/experiments/run-service";
import { IdParamSchema } from "@raceiq/shared/platform/http/route-schemas";
import { AssignRunLapsSchema, ConfirmRunSetupSchema, type ExperimentRunErrorCode, type ExperimentRunView, StartRunSchema } from "@raceiq/shared/racing/experiments/run";
import { type Context, Hono } from "hono";
import { z } from "zod";

const RunParamSchema = z.object({ runId: z.coerce.number().int().positive() });

const MESSAGES: Record<ExperimentRunErrorCode, string> = {
  "experiment-not-found": "Experiment not found",
  "run-not-found": "Run not found",
  "run-open": "Another run is already open",
  "run-ended": "This run has ended",
  "session-type-unknown": "The session type is unknown",
  "identity-mismatch": "The game is running a different car or track",
  "car-required": "Load this experiment's car in the game first",
  "layout-required": "Choose the track layout for this experiment",
  "version-changed": "The version changed",
  "lap-not-unassigned": "That lap is not waiting to be added",
};

async function respond<S extends 200 | 201>(c: Context, status: S, operation: Promise<ExperimentRunView>) {
  try {
    return c.json({ run: await operation }, status);
  } catch (error) {
    if (!(error instanceof ExperimentRunError)) throw error;
    const notFound = error.code === "experiment-not-found" || error.code === "run-not-found";
    return c.json({ error: MESSAGES[error.code], code: error.code, run: error.run }, notFound ? 404 : 409);
  }
}

export const experimentRunRoutes = new Hono()
  .get("/api/experiments/run", async (c) => c.json({ run: await getOpenRunView() }))
  .post("/api/experiments/:id/runs",
    zValidator("param", IdParamSchema),
    zValidator("json", StartRunSchema),
    (c) => respond(c, 201, startRun(c.req.valid("param").id, c.req.valid("json"))))
  .post("/api/experiments/runs/:runId/confirm-setup",
    zValidator("param", RunParamSchema),
    zValidator("json", ConfirmRunSetupSchema),
    (c) => respond(c, 200, confirmRunSetup(c.req.valid("param").runId, c.req.valid("json").versionId)))
  .post("/api/experiments/runs/:runId/resume",
    zValidator("param", RunParamSchema),
    (c) => respond(c, 200, resumeRun(c.req.valid("param").runId)))
  .post("/api/experiments/runs/:runId/end",
    zValidator("param", RunParamSchema),
    (c) => respond(c, 200, endRun(c.req.valid("param").runId)))
  .post("/api/experiments/runs/:runId/assign-laps",
    zValidator("param", RunParamSchema),
    zValidator("json", AssignRunLapsSchema),
    (c) => {
      const { versionId, lapIds } = c.req.valid("json");
      return respond(c, 200, assignRunLaps(c.req.valid("param").runId, versionId, lapIds));
    });
