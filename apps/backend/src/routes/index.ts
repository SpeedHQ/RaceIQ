import { Hono } from "hono";
import { cors } from "hono/cors";
import { errorLogger } from "@raceiq/backend-core/runtime/logger";
import { IS_DEV, IS_E2E } from "@raceiq/backend-core/runtime/config/env";
import { getHttpAccess, isTrustedLocalRequest } from "../runtime/http-access";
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
import { miscRoutes } from "./system/index";
import { cacheRoutes } from "./cache-routes";
import { devRoutes } from "./dev/index";
import { createOnlineApplicationRoutes } from "@raceiq/online/server/routes";
import { getOnlineService } from "../integrations/online";
import { dashboardRoutes } from "./dashboard-routes";
import { cloudLapImportRoutes } from "./cloud-lap-import-routes";

const onlineService = getOnlineService();
const onlineRoutes = createOnlineApplicationRoutes(onlineService, onlineService, { isDev: IS_DEV, serverPort: Number(process.env.SERVER_PORT) || 3117 });

const app = new Hono()
  .use("/*", async (c, next) => {
    const httpAccess = getHttpAccess();
    const denied = await httpAccess.authorize(c.req.raw);
    if (denied) return denied;
    if (httpAccess.usesSessions) c.header("Cache-Control", "no-store");
    await next();
  })
  .use(
    "/*",
    cors({
      origin: (origin, c) => (getHttpAccess().allowsOrigin(origin, c.req.raw) ? origin : ""),
      credentials: true,
      exposeHeaders: ["X-RaceIQ-CSRF"],
      // Studio needs its own headers; reflect them only for trusted origins.
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    }),
  )
  .use("/*", errorLogger())
  .route("/", authRoutes)
  .route("/", createChatGptSubscriptionRoutes({
    authorize: (request) => getHttpAccess().authorize(request),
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
  .route("/", createSessionRoutes(isSessionIdentityInCatalog))
  .route("/", trackRoutes)
  .route("/", carRoutes)
  .route("/", tuneRoutes)
  .route("/", accCarRoutes)
  .route("/", accRoutes)
  .route("/", acEvoCarRoutes)
  .route("/", acEvoRoutes)
  .route("/", f125Routes)
  .route("/", miscRoutes)
  .route("/", cacheRoutes)
  .route("/", onlineRoutes)
  .route("/", cloudLapImportRoutes);

// Fixture import/replay routes stay unavailable in normal production. Compiled
// Playwright runs opt in explicitly so they exercise the packaged server too.
if (IS_DEV || IS_E2E) {
  app.route("/", devRoutes);
}

export type AppType = typeof app;
export default app;
