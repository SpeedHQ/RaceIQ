import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import { isOverlayHideHotkey } from "@raceiq/runtime-config/overlay-hide-hotkey";
import { overlayHostChannel } from "./host-channel";

const EditingBody = z.object({ editing: z.boolean(), gameId: GameIdSchema.optional() });
const MenuBody = z.object({ open: z.boolean() });
const HideHotkeyBody = z.object({ hotkey: z.string().refine(isOverlayHideHotkey) });
const HideHotkeySuspendBody = z.object({ suspended: z.boolean() });

export const overlaysHostRoutes = new Hono()
  .get("/api/overlays/host", (c) => c.json(overlayHostChannel.getStatus(), 200))
  .post("/api/overlays/host/start", (c) => {
    const status = overlayHostChannel.start();
    if (status.state === "unsupported") return c.json({ error: "unsupported" as const }, 409);
    return c.json(status, 200);
  })
  .post("/api/overlays/host/stop", (c) => c.json(overlayHostChannel.stop(), 200))
  .post(
    "/api/overlays/host/editing",
    zValidator("json", EditingBody, (result, c) => {
      if (!result.success) return c.json({ error: "invalid-body" as const }, 400);
    }),
    (c) => {
      const { editing, gameId } = c.req.valid("json");
      const status = overlayHostChannel.setEditing(editing, gameId);
      if (!status) return c.json({ error: "not-running" as const }, 409);
      return c.json(status, 200);
    },
  )
  .post(
    "/api/overlays/menu",
    zValidator("json", MenuBody, (result, c) => {
      if (!result.success) return c.json({ error: "invalid-body" as const }, 400);
    }),
    (c) => {
      overlayHostChannel.setMenuOpen(c.req.valid("json").open);
      return c.body(null, 204);
    },
  )
  .put(
    "/api/overlays/host/hide-hotkey",
    zValidator("json", HideHotkeyBody, (result, c) => {
      if (!result.success) return c.json({ error: "invalid-hotkey" as const }, 400);
    }),
    (c) => c.json(overlayHostChannel.setHideHotkey(c.req.valid("json").hotkey), 200),
  )
  .post(
    "/api/overlays/host/hide-hotkey/suspend",
    zValidator("json", HideHotkeySuspendBody, (result, c) => {
      if (!result.success) return c.json({ error: "invalid-body" as const }, 400);
    }),
    (c) => {
      overlayHostChannel.suspendHideHotkey(c.req.valid("json").suspended);
      return c.body(null, 204);
    },
  );
