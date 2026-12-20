import { Hono } from "hono";
import { parseOverlayLayoutStrict } from "../contracts/layout";
import { getOverlayLayout, saveOverlayLayout } from "./layout-store";

export const overlaysLayoutRoutes = new Hono()
  .get("/api/overlays/layout", (c) => c.json(getOverlayLayout()))
  .put("/api/overlays/layout", async (c) => {
    const body: unknown = await c.req.json().catch(() => undefined);
    const layout = parseOverlayLayoutStrict(body);
    if (!layout) return c.json({ error: "invalid-layout" as const }, 400);
    return c.json(saveOverlayLayout(layout), 200);
  });
