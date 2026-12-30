import { Hono } from "hono";

import type { AssetPackService } from "@raceiq/backend-core/runtime/asset-packs/service";
import { getUpdateState, checkForUpdate, applyUpdate } from "@raceiq/backend-core/runtime/update/check";
import { whatsNew } from "@raceiq/backend-core/runtime/update/whats-new";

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

  // GET /api/update/whats-new — release notes to show once after an update, empty when there are none
  .get("/api/update/whats-new", async (c) => c.json({ releases: await whatsNew.releases() }))

  // POST /api/update/whats-new/dismiss — do not offer those notes again
  .post("/api/update/whats-new/dismiss", (c) => {
    whatsNew.dismiss();
    return c.body(null, 204);
  })

  // POST /api/update/apply — ask the desktop host to install the pending update
  .post("/api/update/apply", async (c) => {
    try {
      await applyUpdate();
      return new Response(null, { status: 204 });
    } catch (e: any) {
      return c.json({ error: e.message }, 400);
    }
  });
