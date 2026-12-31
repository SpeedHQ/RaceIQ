import { zValidator } from "@hono/zod-validator";
import type {
  ScreenStandingsConfig, ScreenStandingsGame, ScreenStandingsProblem, ScreenStandingsRead, ScreenStandingsStatus, ScreenStandingsTestRequest,
} from "@raceiq/shared/telemetry/live/screen-standings";
import { ScreenStandingsGameSchema, ScreenStandingsProblemSchema, ScreenStandingsReadSchema, ScreenStandingsTestRequestSchema } from "@raceiq/shared/telemetry/live/screen-standings";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

const SNAPSHOT_MAX_BYTES = 10 * 1024 * 1024;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PATH = "/api/live/screen-standings";
const NOT_FOUND = { error: "Not found" } as const;

const GameBodySchema = z.object({ gameId: ScreenStandingsGameSchema });
const GameQuerySchema = z.object({ gameId: ScreenStandingsGameSchema.optional() });
const ConfigQuerySchema = z.object({ after: z.coerce.number().int().min(0).optional() });
const ProblemBodySchema = z.object({ problem: ScreenStandingsProblemSchema.nullable() });

/** Methods for one snapshot or test answer false or null when its id is unknown or it is not ready. */
interface ScreenStandingsRoutesService {
  isTrustedLocalRequest(request: Request): boolean;
  /** Held until something changes when `after` is the current read request; an aborted request is released. */
  config(after: number | null, signal: AbortSignal): Promise<ScreenStandingsConfig>;
  read(read: ScreenStandingsRead): Promise<{ capture: boolean }>;
  status(gameId: ScreenStandingsGame | null): Promise<ScreenStandingsStatus>;
  setProblem(problem: ScreenStandingsProblem | null): void;
  requestSnapshot(gameId: ScreenStandingsGame): { requestId: string };
  storeSnapshot(requestId: string, png: Uint8Array<ArrayBuffer>): boolean;
  snapshot(requestId: string): Uint8Array<ArrayBuffer> | null;
  requestTest(requestId: string, request: ScreenStandingsTestRequest): { testId: string } | null;
  storeTest(testId: string, read: ScreenStandingsRead): boolean;
  test(testId: string): ScreenStandingsRead | null;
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
    .post("/api/live/screen-standings/snapshot", zValidator("json", GameBodySchema), (c) => c.json(service.requestSnapshot(c.req.valid("json").gameId)))
    .put(
      "/api/live/screen-standings/snapshot/:requestId",
      bodyLimit({ maxSize: SNAPSHOT_MAX_BYTES, onError: (c) => c.json({ error: "The snapshot is larger than 10 MB" }, 413) }),
      async (c) => {
        const png = new Uint8Array(await c.req.arrayBuffer());
        if (!PNG_SIGNATURE.every((byte, index) => png[index] === byte)) return c.json({ error: "The snapshot must be a PNG image" }, 400);
        return service.storeSnapshot(c.req.param("requestId"), png) ? c.json({ ok: true }) : c.json(NOT_FOUND, 404);
      },
    )
    .get("/api/live/screen-standings/snapshot/:requestId", (c) => {
      const png = service.snapshot(c.req.param("requestId"));
      return png ? c.body(png, 200, { "Content-Type": "image/png", "Cache-Control": "no-store" }) : c.json(NOT_FOUND, 404);
    })
    .post("/api/live/screen-standings/snapshot/:requestId/test", zValidator("json", ScreenStandingsTestRequestSchema), (c) => {
      const test = service.requestTest(c.req.param("requestId"), c.req.valid("json"));
      return test ? c.json(test) : c.json(NOT_FOUND, 404);
    })
    .put("/api/live/screen-standings/tests/:testId", zValidator("json", ScreenStandingsReadSchema), (c) =>
      service.storeTest(c.req.param("testId"), c.req.valid("json")) ? c.json({ ok: true }) : c.json(NOT_FOUND, 404))
    .get("/api/live/screen-standings/tests/:testId", (c) => {
      const read = service.test(c.req.param("testId"));
      return read ? c.json(read) : c.json(NOT_FOUND, 404);
    });
}

export type ScreenStandingsRoutes = ReturnType<typeof createScreenStandingsRoutes>;
