import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { overlayHostChannel } from "../overlays/host-channel";

const EditingBody = z.object({ editing: z.boolean() });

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
      const status = overlayHostChannel.setEditing(c.req.valid("json").editing);
      if (!status) return c.json({ error: "not-running" as const }, 409);
      return c.json(status, 200);
    },
  );
