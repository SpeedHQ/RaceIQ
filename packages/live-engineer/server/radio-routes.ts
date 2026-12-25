import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";

const VolumeBody = z.object({ volume: z.number().min(0).max(1) });

export interface LiveEngineerRadioRouteOptions {
  playRadioCheck(volume: number): void;
  playBeep(volume: number): void;
}

export function createLiveEngineerRadioRoutes({ playRadioCheck, playBeep }: LiveEngineerRadioRouteOptions) {
  return new Hono()
    .post("/api/live-engineer/radio-test", zValidator("json", VolumeBody), (c) => {
      playRadioCheck(c.req.valid("json").volume);
      return c.json({ ok: true as const });
    })
    .post("/api/live-engineer/beep-preview", zValidator("json", VolumeBody), (c) => {
      playBeep(c.req.valid("json").volume);
      return c.json({ ok: true as const });
    });
}
