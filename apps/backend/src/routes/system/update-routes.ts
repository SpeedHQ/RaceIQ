import { Hono } from "hono";

import type { AssetPackService } from "@raceiq/backend-core/runtime/asset-packs/service";
import { getUpdateState, checkForUpdate, applyUpdate } from "@raceiq/backend-core/runtime/update/check";

export const createUpdateRoutes = (assetPacks: Pick<AssetPackService, "statuses" | "reconcile">) => new Hono()
  // GET /api/version — current version, update availability and asset packs
  .get("/api/version", (c) => {
    return c.json({ ...getUpdateState(), packs: assetPacks.statuses() });
  })

  // POST /api/update/check — force a fresh update check, retry missing asset packs without waiting for them, and return both
  .post("/api/update/check", async (c) => {
    void assetPacks.reconcile();
    const result = await checkForUpdate();
    return c.json({ ...result, packs: assetPacks.statuses() });
  })

  // POST /api/update/apply — download and apply the pending update, then restart
  .post("/api/update/apply", async (c) => {
    try {
      await applyUpdate(); // starts download, spawns swap script, then process exits
      return new Response(null, { status: 204 });
    } catch (e: any) {
      return c.json({ error: e.message }, 400);
    }
  });
