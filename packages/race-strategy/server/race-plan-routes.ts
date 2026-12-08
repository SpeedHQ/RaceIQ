import { Hono, type Context } from "hono";
import { zValidator } from "@hono/zod-validator";
import { RacePlanGenerationEvidenceResponseSchema, RacePlanInputSchema, RacePlanRecalculationInputSchema, RacePlanSummariesResponseSchema, RacePlanWeatherSchema, SetActiveRacePlanInputSchema } from "@raceiq/shared/racing/live/race-plan";
import { z } from "zod";
import { GameIdSchema, type GameId } from "@raceiq/shared/games/ids";
import {
  createRacePlan,
  deleteRacePlan,
  getActiveRacePlans,
  InvalidRacePlanError,
  InvalidRacePlanSourceError,
  listRacePlans,
  RacePlanNotFoundError,
  RacePlanSourceNotFoundError,
  setActiveRacePlan,
  updateRacePlan,
  getRacePlanGenerationEvidence,
  getRacePlan,
  listRacePlanSummaries,
} from "./race-plan-queries";
import { publishRacePlansChanged } from "./race-plan-events";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { recalculateRacePlan, RacePlanEvidenceUnavailableError } from "./race-plan-recalculation";

const PlanIdParam = z.object({ id: z.string().min(1).max(200) }).strict();
const ActivePlanInput = SetActiveRacePlanInputSchema;

const GenerationEvidenceQuery = z.object({
  gameId: GameIdSchema,
  carId: z.string().trim().min(1).max(200),
  trackId: z.string().trim().min(1).max(200),
  weather: RacePlanWeatherSchema,
}).strict();

const GameQuery = z.object({ gameId: GameIdSchema }).strict();
function failure(error: unknown, c: Context) {
  if (error instanceof RacePlanNotFoundError) return c.json({ error: "Race plan not found", code: "RACE_PLAN_NOT_FOUND" }, 404);
  if (error instanceof RacePlanSourceNotFoundError) return c.json({ error: "Race plan source not found", code: "RACE_PLAN_SOURCE_NOT_FOUND" }, 404);
  if (error instanceof InvalidRacePlanError || error instanceof InvalidRacePlanSourceError) {
    return c.json({ error: "Invalid race plan", code: "INVALID_RACE_PLAN" }, 400);
  }
  if (error instanceof RacePlanEvidenceUnavailableError) {
    return c.json({ error: "Compatible measured evidence unavailable", code: "RACE_PLAN_EVIDENCE_UNAVAILABLE" }, 422);
  }
  if (error instanceof SyntaxError) return c.json({ error: "Invalid race plan", code: "INVALID_RACE_PLAN" }, 400);
  throw error;
}

function announceChange(gameId: GameId) {
  publishRacePlansChanged(gameId);
  wsManager.broadcastNotification({ type: "race-plans-updated", gameId });
}

function validationHook(result: { success: boolean }, c: Context) {
  if (!result.success) return c.json({ error: "Invalid race plan", code: "INVALID_RACE_PLAN" }, 400);
}

export const racePlanRoutes = new Hono()
  .get("/api/race-plans/generation-evidence", zValidator("query", GenerationEvidenceQuery, validationHook), async (c) => {
    try {
      const baseline = await getRacePlanGenerationEvidence(c.req.valid("query"));
      return c.json(RacePlanGenerationEvidenceResponseSchema.parse({ baseline }));
    } catch {
      return c.json({ code: "STRATEGY_STORAGE_UNAVAILABLE", error: "Strategy storage unavailable" }, 503);
    }
  })
  .get("/api/race-plans/active", async (c): Promise<Response> => c.json({ plans: await getActiveRacePlans() }))
  .get("/api/race-plans/summaries", zValidator("query", GameQuery, validationHook), async (c) => {
    try {
      return c.json(RacePlanSummariesResponseSchema.parse({ plans: await listRacePlanSummaries(c.req.valid("query").gameId) }));
    } catch (error) {
      return failure(error, c);
    }
  })
  .put("/api/race-plans/active", zValidator("json", ActivePlanInput, validationHook), async (c) => {
    try {
      const input = c.req.valid("json");
      const plan = await setActiveRacePlan(input);
      announceChange(input.gameId);
      return c.json({ plan });
    } catch (error) {
      return failure(error, c);
    }
  })
  .get("/api/race-plans", zValidator("query", GameQuery, validationHook), async (c) => {
    try {
      return c.json({ plans: await listRacePlans(c.req.valid("query").gameId) });
    } catch (error) {
      return failure(error, c);
    }
  })
  .post("/api/race-plans", zValidator("json", RacePlanInputSchema, validationHook), async (c) => {
    try {
      const plan = await createRacePlan(c.req.valid("json"));
      announceChange(plan.gameId);
      return c.json(plan, 201);
    } catch (error) {
      return failure(error, c);
    }
  })
  .post("/api/race-plans/:id/recalculate", zValidator("param", PlanIdParam, validationHook), zValidator("json", RacePlanRecalculationInputSchema, validationHook), async (c) => {
    try {
      return c.json(await recalculateRacePlan(c.req.valid("param").id, c.req.valid("json")));
    } catch (error) {
      return failure(error, c);
    }
  })
  .put("/api/race-plans/:id", zValidator("param", PlanIdParam, validationHook), zValidator("json", RacePlanInputSchema, validationHook), async (c) => {
    try {
      const plan = await updateRacePlan(c.req.valid("param").id, c.req.valid("json"));
      announceChange(plan.gameId);
      return c.json(plan);
    } catch (error) {
      return failure(error, c);
    }
  })
  .get("/api/race-plans/:id", zValidator("param", PlanIdParam, validationHook), async (c) => {
    try {
      return c.json(await getRacePlan(c.req.valid("param").id));
    } catch (error) {
      return failure(error, c);
    }
  })
  .delete("/api/race-plans/:id", zValidator("param", PlanIdParam, validationHook), async (c) => {
    const result = await deleteRacePlan(c.req.valid("param").id);
    if (!result) return c.json({ error: "Race plan not found", code: "RACE_PLAN_NOT_FOUND" }, 404);
    announceChange(result.gameId);
    return c.json({ deleted: true });
  });
