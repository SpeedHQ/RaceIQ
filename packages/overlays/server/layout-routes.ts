import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import { parseOverlaySelectionInput, type DisplayedOverlayLayout } from "../contracts/active-layout";
import { overlayHostChannel } from "./host-channel";
import { getActiveOverlayLayout, selectOverlayLayout } from "./layout-store";

/** Malformed JSON must answer the contract's `invalid-selection`, which Hono's built-in json validator cannot. */
const selectionBody = createMiddleware<{ Variables: object }, string, { in: { json: { selection: string } }; out: { json: { selection: string } } }>(async (c, next) => {
  const selection = parseOverlaySelectionInput(await c.req.json().catch(() => undefined));
  if (!selection) return c.json({ error: "invalid-selection" as const }, 400);
  c.req.addValidatedData("json", { selection });
  await next();
});

function displayedOverlayLayout(): DisplayedOverlayLayout {
  const gameId = overlayHostChannel.getDisplayedGameId();
  return gameId ? getActiveOverlayLayout(gameId, overlayHostChannel.getMonitors()) : { gameId: null, selection: null, layout: null };
}

export const overlaysLayoutRoutes = new Hono()
  .get("/api/overlays/active-layout", (c) => {
    const gameId = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
    if (!gameId.success) return c.json({ error: "invalid-game" as const }, 400);
    return c.json(getActiveOverlayLayout(gameId.data, overlayHostChannel.getMonitors()), 200);
  })
  .put("/api/overlays/active-layout", selectionBody, (c) => {
    const gameId = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
    if (!gameId.success) return c.json({ error: "invalid-game" as const }, 400);
    const active = selectOverlayLayout(gameId.data, c.req.valid("json").selection, overlayHostChannel.getMonitors());
    if (!active) return c.json({ error: "not-found" as const }, 404);
    return c.json(active, 200);
  })
  .get("/api/overlays/displayed-layout", (c) => c.json(displayedOverlayLayout(), 200));
