import { Hono } from "hono";
import { cors } from "hono/cors";
import { errorLogger } from "@raceiq/backend-core/runtime/logger";
import { IS_DEV, IS_E2E } from "@raceiq/backend-core/runtime/config/env";
import { httpAccess, isTrustedLocalRequest } from "../runtime/http-access";
import { chatGptAccounts } from "../runtime/chatgpt-subscription-runtime";
import { readCodexUsage } from "@raceiq/assistant/ai/codex-usage";

import { settingsRoutes } from "./settings-routes";
import { authRoutes } from "./auth-routes";
import { createChatGptSubscriptionRoutes } from "./chatgpt-subscription-routes";
import { lapRoutes } from "./laps/index";
import { driverRoutes } from "./driver-routes";
import { chatsRoutes } from "./chats-routes";
import { chatRunRoutes } from "./chat-run-routes";
import { createSessionRoutes } from "@raceiq/sessions-page/server";
import { isSessionIdentityInCatalog } from "../games/session-identity";
import { trackRoutes } from "@raceiq/tracks-catalogue/server";
import { accCarRoutes, acEvoCarRoutes } from "@raceiq/cars-catalogue/server";
import { carRoutes } from "./catalogue-cars";
import { tuneRoutes } from "./tune-routes";
import { accRoutes } from "./games/acc";
import { acEvoRoutes } from "./games/ac-evo";
import { f125Routes } from "./games/f1-2025";
import { iracingRoutes } from "./games/iracing";
import { miscRoutes } from "./system/index";
import { cacheRoutes } from "./cache-routes";
import { devRoutes } from "./dev/index";
import { dashboardRoutes } from "./dashboard-routes";

import { racePlanRoutes } from "@raceiq/race-strategy/server";
const app = new Hono()
  .use("/*", async (c, next) => {
    const denied = await httpAccess.authorize(c.req.raw);
    if (denied) return denied;
    if (httpAccess.usesSessions) c.header("Cache-Control", "no-store");
    await next();
  })
  .use(
    "/*",
    cors({
      origin: (origin, c) => (httpAccess.allowsOrigin(origin, c.req.raw) ? origin : ""),
      credentials: true,
      exposeHeaders: ["X-RaceIQ-CSRF"],
      // Studio needs its own headers; reflect them only for trusted origins.
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    }),
  )
  .use("/*", errorLogger())
  .route("/", authRoutes)
  .route("/", createChatGptSubscriptionRoutes({
    authorize: (request) => httpAccess.authorize(request),
    isTrustedLocal: isTrustedLocalRequest,
    service: chatGptAccounts,
    ...(chatGptAccounts ? { codexUsage: readCodexUsage } : {}),
  }))
  .route("/", settingsRoutes)
  .route("/", lapRoutes)
  .route("/", driverRoutes)
  .route("/", chatsRoutes)
  .route("/", chatRunRoutes)
  .route("/", dashboardRoutes)
  .route("/", racePlanRoutes)
  .route("/", createSessionRoutes(isSessionIdentityInCatalog))
  .route("/", trackRoutes)
  .route("/", carRoutes)
  .route("/", tuneRoutes)
  .route("/", accCarRoutes)
  .route("/", accRoutes)
  .route("/", iracingRoutes)
  .route("/", acEvoCarRoutes)
  .route("/", acEvoRoutes)
  .route("/", f125Routes)
  .route("/", miscRoutes)
  .route("/", cacheRoutes);

// Fixture import/replay routes stay unavailable in normal production. Compiled
// Playwright runs opt in explicitly so they exercise the packaged server too.
if (IS_DEV || IS_E2E) {
  app.route("/", devRoutes);
}

export type AppType = typeof app;
export default app;
