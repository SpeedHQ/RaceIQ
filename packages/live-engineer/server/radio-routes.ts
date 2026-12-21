import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";

const RadioTestBody = z.object({ volume: z.number().min(0).max(1) });

export interface LiveEngineerRadioRouteOptions {
  broadcast: (message: Record<string, unknown>) => void;
}

export function createLiveEngineerRadioRoutes({ broadcast }: LiveEngineerRadioRouteOptions) {
  return new Hono().post("/api/live-engineer/radio-test", zValidator("json", RadioTestBody), (c) => {
    const { volume } = c.req.valid("json");
    broadcast({ type: "live-engineer-radio-test", volume });
    return c.json({ ok: true as const });
  });
}
