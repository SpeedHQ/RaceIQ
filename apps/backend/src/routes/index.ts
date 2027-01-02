import { Hono } from "hono";
import { cors } from "hono/cors";
import { errorLogger } from "@raceiq/backend-core/runtime/logger";
import { IS_DEV, IS_E2E } from "@raceiq/runtime-config/env";
import { screenStandingsRoutes } from "../runtime/screen-standings";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { getHttpAccess, hasDirectLocalAiAccess, isTrustedLocalRequest } from "../runtime/http-access";
import { udpListener } from "../runtime/udp-listener";
import { chatGptAccounts } from "../runtime/chatgpt-subscription-runtime";
import { readCodexUsage } from "@raceiq/assistant/ai/codex-usage";

import { createSettingsRoutes } from "@raceiq/settings/server";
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
import { createSetupsRoutes } from "@raceiq/setups/server";
import { tuneChatRoutes } from "./tune-chat-routes";
import { getSetupsBaseDir, resolveGuardedSetupFile } from "../setups/file-guard";
import { captureF1SetupFromLaps } from "../experiments/setup-lineage";
import { loadArmComparison } from "../experiments/comparison/load";
import { selectCleanLaps } from "../experiments/lap-evidence/selection";
import { resolveLapCorners } from "../tracks/corner-resolution";
import { accRoutes } from "./games/acc";
import { acEvoRoutes } from "./games/ac-evo";
import { lmuSetupRoutes } from "./games/lmu-setups";
import { f125Routes } from "./games/f1-2025";
import { iracingRoutes } from "./games/iracing";
import { miscRoutes } from "./system/index";
import { cacheRoutes } from "./cache-routes";
import { devRoutes } from "./dev/index";
import { createOnlineApplicationRoutes } from "@raceiq/online/server/routes";
import { getOnlineService } from "../integrations/online";
import { dashboardRoutes } from "./dashboard-routes";
import { gameDataRoutes } from "./game-data-routes";
import { logbookRoutes } from "./logbook-routes";
import { liveEngineerEngineRoutes, liveEngineerRadioRenderRoutes, liveEngineerRadioRoutes, liveEngineerTtsRoutes, liveEngineerVoicePack, liveEngineerVoiceRoutes, liveEngineerVoicePackRoutes } from "../runtime/live-engineer";
import { voiceChatModelRoutes } from "../runtime/voice-chat";
import { fuelCalculatorRoutes } from "./fuel-calculator-routes";
import { overlaysHostRoutes, overlaysLayoutRoutes, overlaysPresetsRoutes } from "@raceiq/overlays/server";

const onlineService = getOnlineService();
const createOnlineRoutes = () => createOnlineApplicationRoutes(onlineService, onlineService, { isDev: IS_DEV, serverPort: Number(process.env.SERVER_PORT) || 3117 });

import { eventRoutes } from "@raceiq/event-pipeline/routes";
import { racePlanRoutes } from "@raceiq/race-strategy-core/server";
import { racePlanChatRoutes } from "./race-plan-chat-routes";
import { raceEngineerAskRoutes } from "./race-engineer-ask-routes";
import { createPaintShopRoutes } from "@raceiq/paint-shop/server";
import { paintShopRuntimeAgent } from "../ai/agents";
const app = new Hono()
  .use("/*", async (c, next) => {
    const httpAccess = getHttpAccess();
    const denied = await httpAccess.authorize(c.req.raw);
    if (denied) return denied;
    await next();
    if (httpAccess.usesSessions && !c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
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
  .route("/", createSettingsRoutes({ udpListener, chatGptAccounts, isTrustedLocalRequest, hasDirectLocalAiAccess, checkAutomaticLiveEngineerVoicePackUpdate: () => liveEngineerVoicePack.checkAutomatic() }))
  .route("/", screenStandingsRoutes)
  .route("/", liveEngineerVoicePackRoutes)
  .route("/", liveEngineerEngineRoutes)
  .route("/", liveEngineerRadioRoutes)
  .route("/", liveEngineerRadioRenderRoutes)
  .route("/", liveEngineerTtsRoutes)
  .route("/", liveEngineerVoiceRoutes)
  .route("/", voiceChatModelRoutes)
  .route("/", overlaysLayoutRoutes)
  .route("/", overlaysPresetsRoutes)
  .route("/", overlaysHostRoutes)
  .route("/", fuelCalculatorRoutes)
  .route("/", lapRoutes)
  .route("/", driverRoutes)
  .route("/", chatsRoutes)
  .route("/", chatRunRoutes)
  .route("/", dashboardRoutes)
  .route("/", logbookRoutes)
  .route("/", gameDataRoutes)
  .route("/", raceEngineerAskRoutes)
  .route("/", racePlanChatRoutes)
  .route("/", racePlanRoutes)
  .route("/", createPaintShopRoutes({ agent: paintShopRuntimeAgent }))
  .route("/", eventRoutes)
  .route("/", createSessionRoutes(isSessionIdentityInCatalog))
  .route("/", trackRoutes)
  .route("/", carRoutes)
  .route("/", createSetupsRoutes({ getSetupsBaseDir, resolveGuardedSetupFile, captureF1SetupFromLaps, loadArmComparison, selectCleanLaps, resolveLapCorners }))
  .route("/", tuneChatRoutes)
  .route("/", accCarRoutes)
  .route("/", accRoutes)
  .route("/", iracingRoutes)
  .route("/", acEvoCarRoutes)
  .route("/", acEvoRoutes)
  .route("/", lmuSetupRoutes)
  .route("/", f125Routes)
  .route("/", miscRoutes)
  .route("/", cacheRoutes)
  .route("/", featureFlags().leaderboard ? createOnlineRoutes() : new Hono() as unknown as ReturnType<typeof createOnlineRoutes>);

// Fixture import/replay routes stay unavailable in normal production. Compiled
// Playwright runs opt in explicitly so they exercise the packaged server too.
if (IS_DEV || IS_E2E) {
  app.route("/", devRoutes);
}

export type AppType = typeof app;
export default app;
