import { zValidator } from "@hono/zod-validator";
import {
  ScreenStandingsEditReportSchema, ScreenStandingsEditRequestSchema, ScreenStandingsGameSchema, ScreenStandingsProblemSchema, ScreenStandingsReadSchema,
  type ScreenStandingsConfig, type ScreenStandingsEditReport, type ScreenStandingsEditRequest, type ScreenStandingsEditStatus,
  type ScreenStandingsGame, type ScreenStandingsProblem, type ScreenStandingsRead, type ScreenStandingsStatus,
} from "@raceiq/shared/telemetry/live/screen-standings";
import { Hono } from "hono";
import { z } from "zod";

const PATH = "/api/live/screen-standings";
const NOT_FOUND = { error: "Not found" } as const;

const GameQuerySchema = z.object({ gameId: ScreenStandingsGameSchema.optional() });
const ConfigQuerySchema = z.object({ after: z.coerce.number().int().min(0).optional() });
const ProblemBodySchema = z.object({ problem: ScreenStandingsProblemSchema.nullable() });

/** Methods for one edit answer false or null when its id is unknown. */
interface ScreenStandingsRoutesService {
  isTrustedLocalRequest(request: Request): boolean;
  /** Held until something changes when `after` is the current read request; an aborted request is released. */
  config(after: number | null, signal: AbortSignal): Promise<ScreenStandingsConfig>;
  read(read: ScreenStandingsRead): Promise<{ capture: boolean }>;
  status(gameId: ScreenStandingsGame | null): Promise<ScreenStandingsStatus>;
  setProblem(problem: ScreenStandingsProblem | null): void;
  startEdit(request: ScreenStandingsEditRequest): { editId: string };
  editStatus(editId: string): ScreenStandingsEditStatus | null;
  cancelEdit(editId: string): boolean;
  /** Also false for a finished edit. Throws when the region could not be stored. */
  reportEdit(editId: string, report: ScreenStandingsEditReport): boolean;
}

export function createScreenStandingsRoutes(service: ScreenStandingsRoutesService) {
  return new Hono()
    .use(`${PATH}/*`, async (c, next) => {
      if (!service.isTrustedLocalRequest(c.req.raw)) return c.json({ error: "Only available on this PC" }, 403);
      await next();
    })
    .get("/api/live/screen-standings/config", zValidator("query", ConfigQuerySchema), async (c) => c.json(await service.config(c.req.valid("query").after ?? null, c.req.raw.signal)))
    .post("/api/live/screen-standings/reads", zValidator("json", ScreenStandingsReadSchema), async (c) => c.json(await service.read(c.req.valid("json"))))
    .get("/api/live/screen-standings/status", zValidator("query", GameQuerySchema), async (c) => c.json(await service.status(c.req.valid("query").gameId ?? null)))
    .put("/api/live/screen-standings/problem", zValidator("json", ProblemBodySchema), (c) => {
      service.setProblem(c.req.valid("json").problem);
      return c.json({ ok: true });
    })
    .post("/api/live/screen-standings/edit", zValidator("json", ScreenStandingsEditRequestSchema), (c) => c.json(service.startEdit(c.req.valid("json"))))
    .get("/api/live/screen-standings/edit/:editId", (c) => {
      const status = service.editStatus(c.req.param("editId"));
      return status ? c.json(status) : c.json(NOT_FOUND, 404);
    })
    .delete("/api/live/screen-standings/edit/:editId", (c) => service.cancelEdit(c.req.param("editId")) ? c.body(null, 204) : c.json(NOT_FOUND, 404))
    .put("/api/live/screen-standings/edit/:editId", zValidator("json", ScreenStandingsEditReportSchema), (c) =>
      service.reportEdit(c.req.param("editId"), c.req.valid("json")) ? c.body(null, 204) : c.json(NOT_FOUND, 404));
}

export type ScreenStandingsRoutes = ReturnType<typeof createScreenStandingsRoutes>;
