import { zValidator } from "@hono/zod-validator";
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { z } from "zod";

import { IdParamSchema } from "@raceiq/shared/platform/http/route-schemas";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import type { GameId } from "@raceiq/shared/games/ids";
import { getCommunityTuneById } from "@raceiq/db/community-tune-queries";
import { deleteTune, getTuneById, getTuneUsage, getTunes, insertTune, updateTune } from "@raceiq/db/tune-queries";
import {
  CarIdQuerySchema,
  communityRowToCatalog,
  parseTuneRow,
  validateSettingsForGame,
} from "../tune-shared";
import type { SetupsServerServices } from "../services";
import { exportTuneSetup, listSetupFiles, sha256 } from "./setup-folder";

const CreateTuneSchema = z.object({
  gameId: GameIdSchema, name: z.string().min(1), author: z.string().min(1),
  carId: z.string().min(1), category: z.string().min(1), settings: z.record(z.string(), z.unknown()),
  trackId: z.string().min(1).nullable().optional(), description: z.string().optional().default(""),
  strengths: z.array(z.string()).optional(), weaknesses: z.array(z.string()).optional(),
  bestTracks: z.array(z.string()).optional(), strategies: z.array(z.unknown()).optional(),
  unitSystem: z.enum(["metric", "imperial"]).optional().default("metric"),
  source: z.enum(["user", "catalog-clone", "imported-file"]).optional().default("user"),
  catalogId: z.string().optional(),
});

// All CreateTuneSchema fields optional, minus gameId — a tune's game must not
// be changeable via update.
const UpdateTuneSchema = CreateTuneSchema.omit({ gameId: true }).partial();

async function createTune(body: z.infer<typeof CreateTuneSchema>) {
  if (!validateSettingsForGame(body.gameId, body.settings)) return null;

  const id = await insertTune({
    gameId: body.gameId,
    name: body.name,
    author: body.author,
    carId: body.carId,
    category: body.category,
    trackId: body.trackId,
    description: body.description,
    strengths: body.strengths ? JSON.stringify(body.strengths) : undefined,
    weaknesses: body.weaknesses ? JSON.stringify(body.weaknesses) : undefined,
    bestTracks: body.bestTracks ? JSON.stringify(body.bestTracks) : undefined,
    strategies: body.strategies ? JSON.stringify(body.strategies) : undefined,
    settings: JSON.stringify(body.settings),
    unitSystem: body.unitSystem,
    source: body.source,
    catalogId: body.catalogId,
  });
  return parseTuneRow(await getTuneById(id));
}

export const createTuneResourceRoutes = ({ getSetupsBaseDir }: Pick<SetupsServerServices, "getSetupsBaseDir">) => new Hono()
  // GET /api/tunes — list tunes, optional game/car identity filters
  .get(
    "/api/tunes",
    zValidator("query", CarIdQuerySchema),
    async (c) => {
      const { gameId, carId } = c.req.valid("query");
      const rows = await getTunes({ gameId, carId });
      const gameFiles = new Map<string, Set<string>>();
      const gameFileStatus = async (row: (typeof rows)[number]) => {
        if (row.gameId !== "acc" && row.gameId !== "ac-evo") return {};
        const exported = exportTuneSetup(row);
        if (!exported.ok) return { gameFile: "not-exportable" as const };
        let hashes = gameFiles.get(row.gameId);
        if (!hashes) {
          hashes = new Set();
          const baseDir = await getSetupsBaseDir(row.gameId);
          for (const file of baseDir ? listSetupFiles(row.gameId, baseDir) : []) {
            try { hashes.add(sha256(readFileSync(file.absolutePath))); }
            catch { continue; }
          }
          gameFiles.set(row.gameId, hashes);
        }
        return { gameFile: hashes.has(sha256(exported.bytes)) ? "present" as const : "library-only" as const };
      };
      const listed = [];
      for (const row of rows) listed.push({ ...parseTuneRow(row), lapStats: row.lapStats, ...await gameFileStatus(row) });
      return c.json(listed);
    },
  )

  // GET /api/tunes/:id — get single tune. Static /api/tunes/* GET routes are
  // mounted before this module by tunes/index.ts so they cannot be swallowed.
  .get(
    "/api/tunes/:id",
    zValidator("param", IdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const row = await getTuneById(id);
      if (!row) return c.json({ error: "Tune not found" }, 404);
      return c.json(parseTuneRow(row));
    },
  )

  .get(
    "/api/tunes/:id/usage",
    zValidator("param", IdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const usage = await getTuneUsage(id);
      if (!usage) return c.json({ error: "Tune not found" }, 404);
      return c.json(usage);
    },
  )

  // POST /api/tunes — create tune
  .post(
    "/api/tunes",
    zValidator("json", CreateTuneSchema),
    async (c) => {
      const created = await createTune(c.req.valid("json"));
      if (!created) {
        return c.json({ error: "Invalid settings structure" }, 400);
      }
      return c.json(created, 201);
    },
  )

  // PUT /api/tunes/:id — update tune
  .put(
    "/api/tunes/:id",
    zValidator("param", IdParamSchema),
    zValidator("json", UpdateTuneSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const existing = await getTuneById(id);
      if (!existing) return c.json({ error: "Tune not found" }, 404);

      const body = c.req.valid("json");
      if (body.settings && !validateSettingsForGame(existing.gameId as GameId, body.settings)) {
        return c.json({ error: "Invalid settings structure" }, 400);
      }
      const data: Record<string, any> = {};
      if (body.name !== undefined) data.name = body.name;
      if (body.author !== undefined) data.author = body.author;
      if (body.carId !== undefined) data.carId = body.carId;
      if (body.category !== undefined) data.category = body.category;
      if (body.trackId !== undefined) data.trackId = body.trackId;
      if (body.description !== undefined) data.description = body.description;
      if (body.strengths !== undefined) data.strengths = JSON.stringify(body.strengths);
      if (body.weaknesses !== undefined) data.weaknesses = JSON.stringify(body.weaknesses);
      if (body.bestTracks !== undefined) data.bestTracks = JSON.stringify(body.bestTracks);
      if (body.strategies !== undefined) data.strategies = JSON.stringify(body.strategies);
      if (body.settings !== undefined) data.settings = JSON.stringify(body.settings);
      if (body.unitSystem !== undefined) data.unitSystem = body.unitSystem;
      const updated = await updateTune(id, data);
      if (!updated) return c.json({ error: "Tune not found" }, 404);
      const row = await getTuneById(id);
      return c.json(parseTuneRow(row));
    },
  )

  // DELETE /api/tunes/:id — delete tune
  .delete(
    "/api/tunes/:id",
    zValidator("param", IdParamSchema),
    zValidator("query", z.object({ confirmInUse: z.enum(["true"]).optional() })),
    async (c) => {
      const { id } = c.req.valid("param");
      const { confirmInUse } = c.req.valid("query");
      const usage = await getTuneUsage(id);
      if (!usage) return c.json({ error: "Tune not found" }, 404);
      if ((usage.sessions.length > 0 || usage.assignments.length > 0) && confirmInUse !== "true") {
        return c.json({ error: "Tune is in use", usage }, 409);
      }
      const deleted = await deleteTune(id);
      if (!deleted) return c.json({ error: "Tune not found" }, 404);
      return c.json({ success: true });
    },
  )

  // POST /api/tunes/import — same as POST /api/tunes (batch-ish helper, kept for
  // compatibility with the JSON paste flow in TuneForm)
  .post(
    "/api/tunes/import",
    zValidator("json", CreateTuneSchema),
    async (c) => {
      const created = await createTune(c.req.valid("json"));
      if (!created) {
        return c.json({ error: "Invalid settings structure" }, 400);
      }
      return c.json(created, 201);
    },
  )

  // POST /api/tunes/clone/:catalogId — clone a catalog tune into DB (Forza only)
  .post("/api/tunes/clone/:catalogId", async (c) => {
    const catalogId = c.req.param("catalogId");
    const catalogTune = await getCommunityTuneById(catalogId).then((row) =>
      row ? communityRowToCatalog(row) : undefined,
    );
    if (!catalogTune) return c.json({ error: "Catalog tune not found" }, 404);

    const id = await insertTune({
      gameId: catalogTune.gameId,
      name: `${catalogTune.name} (copy)`,
      author: catalogTune.author,
      carId: catalogTune.carId,
      category: catalogTune.category,
      trackId: catalogTune.trackId,
      description: catalogTune.description,
      strengths: JSON.stringify(catalogTune.strengths ?? []),
      weaknesses: JSON.stringify(catalogTune.weaknesses ?? []),
      bestTracks: JSON.stringify(catalogTune.bestTracks ?? []),
      strategies: JSON.stringify(catalogTune.strategies ?? []),
      settings: JSON.stringify(catalogTune.settings),
      unitSystem: "metric",
      source: "catalog-clone",
      catalogId: catalogTune.id,
    });

    const created = await getTuneById(id);
    return c.json(parseTuneRow(created), 201);
  })

  // POST /api/tunes/:id/duplicate — clone an existing user tune into a fresh row
  .post(
    "/api/tunes/:id/duplicate",
    zValidator("param", IdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const existing = await getTuneById(id);
      if (!existing) return c.json({ error: "Tune not found" }, 404);

      const newId = await insertTune({
        gameId: existing.gameId,
        name: `${existing.name} (copy)`,
        author: existing.author,
        carId: existing.carId,
        category: existing.category,
        trackId: existing.trackId ?? undefined,
        description: existing.description,
        strengths: existing.strengths ?? undefined,
        weaknesses: existing.weaknesses ?? undefined,
        bestTracks: existing.bestTracks ?? undefined,
        strategies: existing.strategies ?? undefined,
        settings: existing.settings,
        unitSystem: existing.unitSystem,
        source: existing.source,
        catalogId: existing.catalogId ?? undefined,
      });
      const created = await getTuneById(newId);
      return c.json(parseTuneRow(created), 201);
    },
  );
