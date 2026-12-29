import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { summarizeVersion } from "@raceiq/backend-core/experiments/version-summary";
import { IdVersionParamSchema } from "@raceiq/shared/platform/http/route-schemas";
import { findSessionVersion } from "./version-routes";

export const experimentSummaryRoutes = new Hono()
  .get("/api/experiments/:id/versions/:versionId/summary",
    zValidator("param", IdVersionParamSchema),
    async (c) => {
      const found = await findSessionVersion(c.req.valid("param"));
      if (found.error !== undefined) return c.json({ error: found.error }, 404);
      return c.json(await summarizeVersion(found.versionId, found.session.gameId));
    }
  );
