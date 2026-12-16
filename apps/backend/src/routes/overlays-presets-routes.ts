import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import { parseOverlayPresetInputStrict, type OverlayPresetInput } from "@raceiq/shared/overlays/presets";
import { deleteOverlayPreset, listOverlayPresets, upsertOverlayPreset } from "../overlays/preset-store";

/** Malformed JSON must answer the contract's `invalid-preset`, which Hono's built-in json validator cannot. */
const presetBody = createMiddleware<{ Variables: object }, string, { in: { json: OverlayPresetInput }; out: { json: OverlayPresetInput } }>(async (c, next) => {
  const input = parseOverlayPresetInputStrict(await c.req.json().catch(() => undefined));
  if (!input) return c.json({ error: "invalid-preset" as const }, 400);
  c.req.addValidatedData("json", input);
  await next();
});

export const overlaysPresetsRoutes = new Hono()
  .get("/api/overlays/presets", (c) => {
    const gameId = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
    if (!gameId.success) return c.json({ error: "invalid-game" as const }, 400);
    return c.json({ presets: listOverlayPresets(gameId.data) }, 200);
  })
  .put("/api/overlays/presets/:id", presetBody, (c) => {
    const gameId = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
    if (!gameId.success) return c.json({ error: "invalid-game" as const }, 400);
    const result = upsertOverlayPreset(gameId.data, c.req.param("id"), c.req.valid("json"));
    if (result.ok) return c.json(result.preset, 200);
    if (result.error === "not-found") return c.json({ error: "not-found" as const }, 404);
    if (result.error === "duplicate-name") return c.json({ error: "duplicate-name" as const }, 409);
    return c.json({ error: "preset-limit" as const }, 409);
  })
  .delete("/api/overlays/presets/:id", (c) => {
    const gameId = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
    if (!gameId.success) return c.json({ error: "invalid-game" as const }, 400);
    if (!deleteOverlayPreset(gameId.data, c.req.param("id"))) return c.json({ error: "not-found" as const }, 404);
    return c.body(null, 204);
  });
