import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { RaceIqOnlinePort,OnlineCommandResult } from "../contracts/index";
import { CHANNEL_PLATFORMS } from "../contracts/channels";
import type { OnlineWorkerPort } from "./worker-protocol";
import { onlineAuthPage } from "./auth-page";
import { createOnlineDataRoutes } from "./data-routes";
import { onlineErrorStatus } from "./errors";
import { createLeaderboardRoutes } from "./leaderboards";

const id = z.string().min(1).max(512);
const context = z.object({ expectedRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), accountEpoch: id }).strict();
const connect = context.extend({ browserReturnTo: z.string().max(4096).optional() }).strict();
const versions = z.object({ termsVersion: id, privacyVersion: id }).strict();
const preferences = z.object({ visibility: z.enum(["private", "public"]) }).strict();
const consent = context.extend({ acceptedPolicyVersions: versions });
const preferenceInput = context.extend({ preferences });
const cancel = context.extend({ flowId: id });
const displayName = context.extend({ displayName: z.string().trim().min(2).max(32).nullable() });
const channel = context.extend({ platform: z.enum(CHANNEL_PLATFORMS) });
const CALLBACK_PATHS = ["/api/online/auth/callback", "/api/online/channels/callback"];

const trustedHosts: Record<string, true> = { localhost: true, "127.0.0.1": true, "[::1]": true, "raceiq.localhost": true };
function trustedUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return Object.hasOwn(trustedHosts, url.hostname) && (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
  } catch { return false; }
}

/** The factory also allows isolated runtime verification without replacing production handlers. */
type OnlineRoutePort = RaceIqOnlinePort & Pick<OnlineWorkerPort, "handleAuthCallback" | "handleChannelCallback">;
export function createOnlineRoutes(port: OnlineRoutePort, options: { isDev: boolean; serverPort: number } = { isDev: process.env.NODE_ENV !== "production", serverPort: Number(process.env.SERVER_PORT) || 3117 }) {
  const validate = <T extends z.ZodType>(schema: T) => zValidator("json", schema, async (result, c) => {
    if (!result.success) return c.json({ ok: false, error: { code: "invalid_request", retryable: false, retryAfter: null }, state: await port.getState() } satisfies OnlineCommandResult, 400);
  });
  const answerBrowser = async (c: Context, purpose: "sign-in" | "channel", handle: (url: string) => Promise<boolean>) => {
    const nonce = crypto.randomUUID();
    c.header("Referrer-Policy", "no-referrer");
    c.header("Content-Security-Policy", `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    c.header("X-Content-Type-Options", "nosniff");
    let handled = false;
    if (c.req.header("Host") === `127.0.0.1:${options.serverPort}`) {
      try { handled = await handle(c.req.url); } catch { /* Keep browser response generic. */ }
    }
    return c.html(onlineAuthPage(purpose, handled, nonce), handled ? 200 : 400);
  };
  return new Hono()
    .use("/api/*", async (c, next) => {
      if (!c.req.path.startsWith("/api/online/") && c.req.path!=="/api/driver-bindings" && c.req.path!=="/api/driver-summary") return next();
      const requestUrl = new URL(c.req.url);
      const origin = c.req.header("Origin");
      const fetchSite = c.req.header("Sec-Fetch-Site");
      // Same-origin desktop traffic and explicitly known local dev origins only.
      // Never reflect arbitrary origins inherited from the app's development CORS.
      let parsedOrigin: URL | null = null;
      if (origin) {
        try { parsedOrigin = new URL(origin); } catch { throw new HTTPException(400); }
      }
      const devOrigin = parsedOrigin && options.isDev ? parsedOrigin : null;
      const devName = process.env.RACEIQ_DEV_PORTLESS_NAME ?? "raceiq";
      const allowedDevOrigin = devOrigin?.protocol === "http:" && devOrigin.port === "1355"
        && (devOrigin.hostname === `${devName}.localhost` || devOrigin.hostname.endsWith(`.${devName}.localhost`));
      const allowedOrigin = !origin || (trustedUrl(origin) && parsedOrigin?.origin === requestUrl.origin) || allowedDevOrigin;
      const callbackRequest = c.req.method === "GET" && requestUrl.hostname === "127.0.0.1"
        && Number(requestUrl.port) === options.serverPort
        && CALLBACK_PATHS.includes(requestUrl.pathname);
      if (!trustedUrl(c.req.url) || !allowedOrigin || (fetchSite === "cross-site" && !callbackRequest)) {
        return c.json({ ok: false, error: { code: "invalid_request", retryable: false, retryAfter: null }, state: await port.getState() } satisfies OnlineCommandResult, 400);
      }
      if (c.req.method !== "GET" && c.req.method !== "OPTIONS" && !/^application\/json(?:\s*;|$)/i.test(c.req.header("Content-Type") ?? "")) {
        return c.json({ ok: false, error: { code: "invalid_request", retryable: false, retryAfter: null }, state: await port.getState() } satisfies OnlineCommandResult, 400);
      }
      c.header("Cache-Control", "no-store");
      await next();
    })
    .onError((cause, c) => {
      const code = cause instanceof Error && "code" in cause && cause.code==="stale_state" ? "stale_state"
        : cause instanceof HTTPException && cause.status===400 ? "invalid_request" : "service_unavailable";
      return c.json({ok:false,error:{code,retryable:code==="service_unavailable",retryAfter:null}},onlineErrorStatus(code));
    })
    .get("/api/online/auth/callback", (c) => answerBrowser(c, "sign-in", (url) => port.handleAuthCallback(url)))
    .get("/api/online/channels/callback", (c) => answerBrowser(c, "channel", (url) => port.handleChannelCallback(url)))
    .get("/api/online/state", async (c) => c.json(await port.getState()))
    .post("/api/online/connect", validate(connect), async (c) => {
      const result = await port.connect(c.req.valid("json"));
      return c.json(result, result.ok ? 202 : onlineErrorStatus(result.error.code));
    })
    .post("/api/online/connect/cancel", validate(cancel), async (c) => {
      const result = await port.cancelSignIn(c.req.valid("json"));
      return c.json(result, result.ok ? 200 : onlineErrorStatus(result.error.code));
    })
    .put("/api/online/consent", validate(consent), async (c) => {
      const result = await port.acceptConsent(c.req.valid("json"));
      return c.json(result, result.ok ? 200 : onlineErrorStatus(result.error.code));
    })
    .put("/api/online/preferences", validate(preferenceInput), async (c) => {
      const result = await port.setPreferences(c.req.valid("json"));
      return c.json(result, result.ok ? 200 : result.error.code === "preferences_failed" && !result.error.retryable ? 500 : onlineErrorStatus(result.error.code));
    })
    .put("/api/online/name", validate(displayName), async (c) => {
      const result = await port.setDisplayName(c.req.valid("json"));
      return c.json(result, result.ok ? 200 : onlineErrorStatus(result.error.code));
    })
    .post("/api/online/channels/connect", validate(channel), async (c) => {
      const result = await port.connectChannel(c.req.valid("json"));
      return c.json(result, result.ok ? 202 : onlineErrorStatus(result.error.code));
    })
    .post("/api/online/channels/cancel", validate(context), async (c) => {
      const result = await port.cancelChannel(c.req.valid("json"));
      return c.json(result, result.ok ? 200 : onlineErrorStatus(result.error.code));
    })
    .post("/api/online/channels/disconnect", validate(channel), async (c) => {
      const result = await port.disconnectChannel(c.req.valid("json"));
      return c.json(result, result.ok ? 200 : onlineErrorStatus(result.error.code));
    })
    .post("/api/online/export", validate(context), async (c) => {
      const result = await port.exportAccount(c.req.valid("json"));
      if (!result.ok) return c.json(result, onlineErrorStatus(result.error.code));
      return c.body(result.data, 200, { "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="raceiq-my-data.json"' });
    })
    .post("/api/online/delete-account", validate(context), async (c) => {
      const result = await port.deleteAccount(c.req.valid("json"));
      return c.json(result, result.ok ? 200 : onlineErrorStatus(result.error.code));
    })
    .post("/api/online/sign-out", validate(context), async (c) => {
      const result = await port.signOut(c.req.valid("json"));
      return c.json(result, result.ok ? 200 : onlineErrorStatus(result.error.code));
    });
}
export function createOnlineApplicationRoutes(
  port: OnlineRoutePort,
  dataPort: OnlineWorkerPort,
  options?: { isDev: boolean; serverPort: number },
) {
  return createOnlineRoutes(port, options).route("/", createOnlineDataRoutes(dataPort)).route("/", createLeaderboardRoutes());
}
