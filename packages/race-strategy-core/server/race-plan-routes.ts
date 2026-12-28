import { Hono, type Context } from "hono";
import { zValidator } from "@hono/zod-validator";
import { RacePlanGenerationEvidenceResponseSchema, RacePlanInputSchema, RacePlanRecalculationInputSchema, RacePlanSummariesResponseSchema, RacePlanWeatherSchema, SetActiveRacePlanInputSchema } from "@raceiq/shared/racing/strategy/race-plan";
import { KeepRacePlanRequestSchema } from "@raceiq/shared/racing/strategy/auto-race-plan";
import { z } from "zod";
import { GameIdSchema, type GameId } from "@raceiq/shared/games/ids";
import { getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { getTireThresholdOverrides } from "@raceiq/runtime-config/settings";
import {
  createRacePlan,
  deleteRacePlan,
  getActiveRacePlans,
  InvalidRacePlanError,
  InvalidRacePlanSourceError,
  listRacePlans,
  RacePlanNotFoundError,
  RacePlanSaveSchema,
  RacePlanSourceNotFoundError,
  setActiveRacePlan,
  updateRacePlan,
  getRacePlanGenerationEvidence,
  getRacePlanGenerationReport,
  getRacePlan,
  keepRacePlan,
  listRacePlanSummaries,
  RacePlanNotAutomaticError,
} from "./race-plan-queries";
import { optimizeRacePlanResult, type OptimizeRacePlanInput } from "../contracts/optimize-race-plan";
import { enrichPlanSources } from "./plan-sources";
import { getPaceEvidence } from "./pace-evidence";
import { getSessionForecast } from "./weather-forecast";
import { publishRacePlansChanged } from "./race-plan-events";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { recalculateRacePlan, RacePlanEvidenceUnavailableError } from "./race-plan-recalculation";
import { strategySessionExists } from "./strategy-queries";
import { adoptRecalculatedPlan, getRaceStrategySnapshot, refreshLiveSnapshotForPlan, RacePlanExecutionConflictError } from "./race-plan-execution";

const PlanIdParam = z.object({ id: z.string().min(1).max(200) }).strict();
const ActivePlanInput = SetActiveRacePlanInputSchema;

const GenerationEvidenceQuery = z.object({
  gameId: GameIdSchema,
  carId: z.string().trim().min(1).max(200),
  trackId: z.string().trim().min(1).max(200),
  weather: RacePlanWeatherSchema,
  sessionId: z.coerce.number().int().positive().optional(),
}).strict();

const PaceEvidenceQuery = z.object({
  carId: z.string().trim().min(1).max(200),
  trackId: z.string().trim().min(1).max(200),
  pi: z.string().trim().refine(
    (value) => value === "" || value === "null" || Number.isFinite(Number(value)),
    { message: "Invalid pi" },
  ).optional(),
}).strict();

const OptimizeRacePlanRequest = z.object({
  input: RacePlanInputSchema,
  sessionId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
}).strict();

const SnapshotQuery = z.object({
  sessionId: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}).strict();

const AdoptRecalculatedRequest = z.object({
  sessionId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  executionRevision: z.number().int().positive(),
  planUpdatedAt: z.string().min(1).max(80),
}).strict();

function paceValidation(result: { success: boolean }, c: Context) {
  if (!result.success) return c.json({ error: "Malformed strategy request", code: "INVALID_STRATEGY_REQUEST" }, 400);
}

function failure(error: unknown, c: Context) {
  if (error instanceof RacePlanNotFoundError) return c.json({ error: "Race plan not found", code: "RACE_PLAN_NOT_FOUND" }, 404);
  if (error instanceof RacePlanNotAutomaticError) return c.json({ error: "Race plan is not automatic", code: "RACE_PLAN_NOT_AUTOMATIC" }, 409);
  if (error instanceof RacePlanSourceNotFoundError) return c.json({ error: "Race plan source not found", code: "RACE_PLAN_SOURCE_NOT_FOUND" }, 404);
  if (error instanceof InvalidRacePlanError || error instanceof InvalidRacePlanSourceError) {
    return c.json({ error: "Invalid race plan", code: "INVALID_RACE_PLAN" }, 400);
  }
  if (error instanceof RacePlanEvidenceUnavailableError) {
    return c.json({ error: "Compatible measured evidence unavailable", code: "RACE_PLAN_EVIDENCE_UNAVAILABLE" }, 422);
  }
  if (error instanceof RacePlanExecutionConflictError) {
    return c.json({ error: error.message, code: "RACE_PLAN_EXECUTION_CONFLICT" }, 409);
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
      const { sessionId, ...query } = c.req.valid("query");
      return c.json(RacePlanGenerationEvidenceResponseSchema.parse(await getRacePlanGenerationReport({ ...query, liveSessionId: sessionId ?? null })));
    } catch {
      return c.json({ code: "STRATEGY_STORAGE_UNAVAILABLE", error: "Strategy storage unavailable" }, 503);
    }
  })
  .get("/api/race-strategy/pace-evidence", zValidator("query", PaceEvidenceQuery, paceValidation), async (c) => {
    const game = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
    if (!game.success) return c.json({ error: "Valid X-Game-Id is required", code: "INVALID_STRATEGY_REQUEST" }, 400);
    const query = c.req.valid("query");
    const pi = query.pi === undefined || query.pi === "" || query.pi === "null" ? null : Number(query.pi);
    try {
      return c.json(await getPaceEvidence({ gameId: game.data, carId: query.carId, trackId: query.trackId, pi }));
    } catch {
      return c.json({ code: "STRATEGY_STORAGE_UNAVAILABLE", error: "Strategy storage unavailable" }, 503);
    }
  })
  .post("/api/race-plans/optimize", zValidator("json", OptimizeRacePlanRequest, (result, c) => {
    if (result.success) return;
    const error = result as unknown as {
      error?: { issues?: readonly { path?: readonly PropertyKey[]; message?: string }[] };
    };
    const issues = error.error?.issues ?? [];
    const minMax = issues.find((issue) =>
      issue.path?.at(-1) === "minPitStops" && issue.message === "Minimum pit stops cannot exceed maximum pit stops");
    if (minMax?.message) return c.json({ error: minMax.message, code: "INVALID_RACE_PLAN", field: "minPitStops" }, 400);
    return c.json({ error: "Invalid race plan", code: "INVALID_RACE_PLAN" }, 400);
  }), async (c) => {
    const request = c.req.valid("json");
    const input = request.input;
    const game = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
    if (!game.success || game.data !== input.gameId) {
      return c.json({ error: "Valid X-Game-Id matching race plan gameId is required", code: "INVALID_RACE_PLAN" }, 400);
    }
    const sessionId = request.sessionId ?? null;
    const loaded = await Promise.all([
      getPaceEvidence({ gameId: input.gameId, carId: input.carId, trackId: input.trackId, pi: input.pi }, { sessionId }),
      getRacePlanGenerationEvidence({ gameId: input.gameId, carId: input.carId, trackId: input.trackId, weather: input.weather ?? "any", liveSessionId: sessionId }),
    ]).catch(() => null);
    if (loaded === null) {
      return c.json({ code: "STRATEGY_STORAGE_UNAVAILABLE", error: "Strategy storage unavailable" }, 503);
    }
    const [evidence, baseline] = loaded;
    const raceSeconds = input.raceLength?.mode === "time" ? input.raceLength.durationSeconds : null;
    const forecast = sessionId === null ? [] : getSessionForecast(sessionId, raceSeconds);
    const forecastSource: "game" | "none" = forecast.length > 0 ? "game" : "none";
    const optimizeInput: OptimizeRacePlanInput = { ...input, baseline };
    const thresholds = (compound: string) => getTireThresholds(getTireThresholdOverrides(), input.gameId, compound);
    const result = optimizeRacePlanResult(optimizeInput, { ...evidence, baseline }, thresholds, forecast);
    if (!result.ok) {
      const optimizeFailure = result.error;
      if (optimizeFailure.code === "invalid-pit-stop-limits") {
        return c.json({
          error: optimizeFailure.message,
          code: "INVALID_RACE_PLAN",
          ...(optimizeFailure.limit ? { field: optimizeFailure.limit } : {}),
        }, 400);
      }
      return c.json({
        error: optimizeFailure.message,
        code: "RACE_PLAN_INFEASIBLE",
        limit: optimizeFailure.limit,
        constraint: optimizeFailure.constraint,
      }, 422);
    }
    const plans = result.plans.map((plan) => enrichPlanSources(plan, baseline));
    return c.json({ plans, forecastSource });
  })
  .get("/api/race-plans/active", async (c): Promise<Response> => c.json({ plans: await getActiveRacePlans() }))
  .get("/api/race-plans/summaries", async (c) => {
    const game = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
    if (!game.success) return c.json({ error: "Valid X-Game-Id is required", code: "INVALID_STRATEGY_REQUEST" }, 400);
    try {
      return c.json(RacePlanSummariesResponseSchema.parse({ plans: await listRacePlanSummaries(game.data) }));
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
  .get("/api/race-plans", async (c) => {
    const game = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
    if (!game.success) return c.json({ error: "Valid X-Game-Id is required", code: "INVALID_STRATEGY_REQUEST" }, 400);
    try {
      return c.json({ plans: await listRacePlans(game.data) });
    } catch (error) {
      return failure(error, c);
    }
  })
  .post("/api/race-plans", zValidator("json", RacePlanSaveSchema, validationHook), async (c) => {
    try {
      const plan = await createRacePlan(c.req.valid("json"));
      announceChange(plan.gameId);
      return c.json(plan, 201);
    } catch (error) {
      return failure(error, c);
    }
  })
  .get("/api/race-strategy/snapshot", zValidator("query", SnapshotQuery, paceValidation), async (c) => {
    const game = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
    if (!game.success) return c.json({ error: "Valid X-Game-Id is required", code: "INVALID_STRATEGY_REQUEST" }, 400);
    try {
      const sessionId = c.req.valid("query").sessionId;
      if (!await strategySessionExists(sessionId, game.data)) return c.json({ code: "STRATEGY_NOT_FOUND", error: "Session not found" }, 404);
      return c.json(await getRaceStrategySnapshot(sessionId));
    } catch {
      return c.json({ code: "STRATEGY_STORAGE_UNAVAILABLE", error: "Strategy storage unavailable" }, 503);
    }
  })
  .post("/api/race-plans/:id/recalculate", zValidator("param", PlanIdParam, validationHook), zValidator("json", RacePlanRecalculationInputSchema, validationHook), async (c) => {
    try {
      return c.json(await recalculateRacePlan(c.req.valid("param").id, c.req.valid("json")));
    } catch (error) {
      return failure(error, c);
    }
  })
  .post("/api/race-plans/:id/adopt-recalculated", zValidator("param", PlanIdParam, validationHook), zValidator("json", AdoptRecalculatedRequest, validationHook), async (c) => {
    const game = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
    if (!game.success) return c.json({ error: "Valid X-Game-Id is required", code: "INVALID_STRATEGY_REQUEST" }, 400);
    try {
      const body = c.req.valid("json");
      if (!await strategySessionExists(body.sessionId, game.data)) return c.json({ code: "STRATEGY_NOT_FOUND", error: "Session not found" }, 404);
      const plan = await adoptRecalculatedPlan(c.req.valid("param").id, body);
      announceChange(plan.gameId);
      return c.json(plan);
    } catch (error) {
      return failure(error, c);
    }
  })
  .post("/api/race-plans/:id/keep", zValidator("param", PlanIdParam, validationHook), zValidator("json", KeepRacePlanRequestSchema, validationHook), async (c) => {
    try {
      const plan = await keepRacePlan(c.req.valid("param").id, c.req.valid("json").activate);
      await refreshLiveSnapshotForPlan(plan.id);
      announceChange(plan.gameId);
      return c.json(plan);
    } catch (error) {
      if (error instanceof RacePlanNotFoundError || error instanceof RacePlanNotAutomaticError) return failure(error, c);
      return c.json({ code: "STRATEGY_STORAGE_UNAVAILABLE", error: "Strategy storage unavailable" }, 503);
    }
  })
  .put("/api/race-plans/:id", zValidator("param", PlanIdParam, validationHook), zValidator("json", RacePlanSaveSchema, validationHook), async (c) => {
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
    try {
      const result = await deleteRacePlan(c.req.valid("param").id);
      if (!result) return c.json({ error: "Race plan not found", code: "RACE_PLAN_NOT_FOUND" }, 404);
      announceChange(result.gameId);
      return c.json({ deleted: true });
    } catch (error) {
      return failure(error, c);
    }
  });
