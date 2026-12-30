import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { summarizeVersion } from "@raceiq/backend-core/experiments/version-summary";
import { IdVersionParamSchema } from "@raceiq/shared/platform/http/route-schemas";
import { findSessionVersion } from "./version-routes";

export const experimentSummaryRoutes = new Hono()
  .get("/api/experiments/:id/versions/:versionId/summary",
    zValidator("param", IdVersionParamSchema),
    async (c) => {
      const { error, versionId, session } = await findSessionVersion(c.req.valid("param"));
      return error === undefined ? c.json(await summarizeVersion(versionId, session.gameId)) : c.json({ error }, 404);
    }
  );
