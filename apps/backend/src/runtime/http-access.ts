import { KNOWN_GAME_IDS } from "@raceiq/shared/games/ids";
import { LOCAL_ONLY_PATH } from "@raceiq/shared/platform/http/local-only-path";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import type { DashboardAuth, DashboardNetwork } from "@raceiq/backend-core/runtime/dashboard-auth";
import { RADIO_AUDIO_MAIN_PATH } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";

type RequestListener = Pick<Bun.Server<unknown>, "port" | "requestIP">;
const requestListeners = new WeakMap<Request, RequestListener | null>();
const sharedAuthorizationCache = new WeakMap<Request, Promise<Response | undefined>>();
const directLocalAiAccess = new AsyncLocalStorage<boolean>();

const devLocalAiProxyToken = process.env.NODE_ENV !== "production" ? process.env.DEV_LOCAL_AI_PROXY_TOKEN : undefined;

/**
 * Read-only data the stream overlay page (`/overlay`) needs. Public on purpose, so OBS browser
 * sources work without signing in: live telemetry (`/ws`, which accepts only subscription
 * messages), the displayed overlay layout and host status, the session list and recap, track geometry, and each game's car and track names.
 * Only GET/HEAD; other writes still need sign-in.
 */
const PUBLIC_OVERLAY_READS = new RegExp(/^\/(?:ws|api\/overlays\/(?:host|displayed-layout)|api\/sessions(?:\/\d+\/recap)?|api\/track-(?:outline|boundaries|sector-boundaries)\/[^/]+|api\/game-data\/(?:GAME_ID))$/.source.replace("GAME_ID", KNOWN_GAME_IDS.join("|")));

/** Layouts the desktop overlay canvas loads to edit. Browsers send no Origin on same-origin GETs, so none is required. */
function isLocalOverlayLayoutRead(request: Request, pathname: string): boolean {
  return request.method === "GET" && ["/api/overlays/active-layout", "/api/overlays/presets"].includes(pathname) && isTrustedLocalRequest(request);
}

const LOCAL_OVERLAY_LAYOUT_WRITES = /^\/api\/overlays\/(?:active-layout|presets\/[^/]+)$/;

/**
 * Edits from the desktop overlay canvas (`/overlay?monitors=…`), which runs over the game without a
 * sign-in. Allowed only for same-PC requests from the loopback origin; the Origin header is
 * required, so other web pages cannot forge them.
 */
function isLocalOverlayEdit(request: Request, pathname: string): boolean {
  const edit = (request.method === "PUT" && LOCAL_OVERLAY_LAYOUT_WRITES.test(pathname))
    || (request.method === "POST" && pathname === "/api/overlays/host/editing");
  return edit && isTrustedLocalRequest(request, true);
}

function isPublicOverlayAccess(request: Request, pathname: string): boolean {
  if (["GET", "HEAD"].includes(request.method) && PUBLIC_OVERLAY_READS.test(pathname)) return true;
  return isLocalOverlayLayoutRead(request, pathname) || isLocalOverlayEdit(request, pathname);
}

/**
 * The desktop app's audio player runs outside the webview, so it has no sign-in. Browsers always send
 * Origin when they open a WebSocket, so a web page cannot use this.
 */
function isNativeRadioClient(request: Request, pathname: string): boolean {
  return request.method === "GET" && pathname === RADIO_AUDIO_MAIN_PATH
    && !request.headers.has("origin") && !request.headers.has("x-raceiq-local-ai-proxy") && isTrustedLocalRequest(request);
}

const STANDINGS_SHELL_REQUESTS = /^(?:GET config|POST reads|PUT problem|PUT edit\/[^/]+)$/;
const STANDINGS_PATH = "/api/live/screen-standings/";

/** The desktop app reads the standings from the screen outside the webview, so it has no sign-in either. It sends its Origin itself. */
function isStandingsShell(request: Request, pathname: string): boolean {
  return pathname.startsWith(STANDINGS_PATH) && STANDINGS_SHELL_REQUESTS.test(`${request.method} ${pathname.slice(STANDINGS_PATH.length)}`)
    && !request.headers.has("x-raceiq-local-ai-proxy") && isTrustedLocalRequest(request, true);
}

const API_PATH = /^\/(?:api|studio-api|ws)(?:\/|$)/;

function isBlockedCrossSite(request: Request, pathname: string): boolean {
  if (request.headers.get("sec-fetch-site") !== "cross-site") return false;
  const navigation = request.method === "GET" && request.headers.get("sec-fetch-mode") === "navigate" && !API_PATH.test(pathname);
  return !navigation;
}

function preflightResponse(request: Request, origin: string): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
      "Access-Control-Allow-Headers": request.headers.get("access-control-request-headers") || "content-type",
      Vary: "Origin, Access-Control-Request-Headers",
    },
  });
}

// The public bundle contains only the login/setup shell. Apart from the
// public overlay reads, application data, Studio and telemetry stay
// behind the session gate.
function isSessionBootstrapOrShell(request: Request, pathname: string): boolean {
  if (["/api/auth/status", "/api/auth/setup", "/api/auth/login", "/api/auth/discord/start", "/api/auth/discord/finish", "/api/auth/discord/cancel"].includes(pathname)) return true;
  return !API_PATH.test(pathname) && ["GET", "HEAD"].includes(request.method);
}

async function sessionAuthorization(auth: DashboardAuth, request: Request, pathname: string): Promise<Response | undefined> {
  if (isSessionBootstrapOrShell(request, pathname)) return;
  const status = await auth.status(request);
  if (status.pending) return Response.json({ error: "setup_required" }, { status: 423 });
  if (status.protected && !status.authenticated) return Response.json({ error: "login_required" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  if (status.csrf && !["GET", "HEAD", "OPTIONS"].includes(request.method) && request.headers.get("x-raceiq-csrf") !== status.csrf) return new Response("Forbidden", { status: 403 });
}

function trustedLocalOrigin(request: Request): string | null {
  const listener = requestListeners.get(request);
  if (!listener?.port) return null;
  const peer = listener.requestIP(request)?.address;
  const ipv4Loopback = peer === "127.0.0.1" || peer === "::ffff:127.0.0.1";
  if (!ipv4Loopback && peer !== "::1") return null;
  const authority = request.headers.get("Host");
  const url = new URL(request.url);
  if (url.protocol !== "http:" || authority !== url.host || Number(url.port || 80) !== listener.port) return null;

  const proof = request.headers.get("x-raceiq-local-ai-proxy");
  if (proof !== null) {
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return null;
    if (!devLocalAiProxyToken || !/^[a-f0-9]{64}$/.test(devLocalAiProxyToken) || !/^[a-f0-9]{64}$/.test(proof)
      || !timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(devLocalAiProxyToken, "hex"))) return null;
    const forwardedHost = request.headers.get("x-forwarded-host");
    const localOnly = LOCAL_ONLY_PATH.test(url.pathname);
    if (request.headers.get("x-forwarded-proto") !== "http" || !forwardedHost
      || (!/^(?:[a-z0-9-]+\.)+localhost(?::\d+)?$/.test(forwardedHost)
        && !(localOnly && /^127\.0\.0\.1:\d+$/.test(forwardedHost)))) return null;
    return URL.parse(`http://${forwardedHost}`)?.origin ?? null;
  }

  if (!ipv4Loopback || url.hostname !== "127.0.0.1") return null;

  for (const name of request.headers.keys()) {
    if (name === "forwarded" || name.startsWith("x-forwarded-") || name === "x-real-ip") return null;
  }
  return url.origin;
}

export function isTrustedLocalRequest(request: Request, requireOrigin = false): boolean {
  const expected = trustedLocalOrigin(request);
  const origin = request.headers.get("Origin");
  return expected !== null && (origin === expected || (!requireOrigin && origin === null));
}

export function withDirectLocalAiAccess<T>(request: Request, run: () => T): T {
  return directLocalAiAccess.run(isTrustedLocalRequest(request, true), run);
}

export function hasDirectLocalAiAccess(): boolean {
  return directLocalAiAccess.getStore() === true;
}

export function beginRequestAuthorization(request: Request, listener: RequestListener | null = null): void {
  requestListeners.set(request, listener);
}

// The native URL uses IPv4 explicitly. Resolve localhost to IPv4 in desktop
// mode rather than binding it twice if the runtime already resolves it there.
function resolveDesktopLocalhost(hosts: string[]): void {
  for (let i = hosts.length - 1; i >= 0; i--) {
    if (hosts[i] !== "localhost") continue;
    if (hosts.includes("127.0.0.1") || hosts.includes("0.0.0.0")) hosts.splice(i, 1);
    else hosts[i] = "127.0.0.1";
  }
  // Preserve LAN listeners; an IPv4 wildcard already covers the native URL.
  // Treat the IPv6 wildcard as dual-stack to avoid overlapping binds.
  if (!hosts.some((host) => host === "127.0.0.1" || host === "0.0.0.0" || host === "::")) hosts.push("127.0.0.1");
}

function resolveListenHosts(env: NodeJS.ProcessEnv, network: DashboardNetwork | undefined): string[] {
  // Preserve Bun's existing all-interface listener for upgrades, including Docker.
  const hosts = env.SERVER_HOST ? [env.SERVER_HOST] : [...(network?.hosts ?? ["0.0.0.0"])];
  if (env.RACEIQ_DESKTOP === "1") resolveDesktopLocalhost(hosts);
  return hosts;
}

// Saved browser origins add domain names; they must not lock out selected
// listeners. Resolve preserved wildcard listeners to current local addresses.
function resolveListenerHosts(hosts: string[], auth: DashboardAuth | undefined): Set<string> {
  const listenerHosts = new Set(hosts.filter((host) => host !== "0.0.0.0" && host !== "::"));
  if (!auth || !(hosts.includes("0.0.0.0") || hosts.includes("::"))) return listenerHosts;
  for (const values of Object.values(networkInterfaces())) {
    for (const value of values ?? []) {
      if (hosts.includes("::") || value.family === "IPv4") listenerHosts.add(value.address);
    }
  }
  return listenerHosts;
}

function configuredOriginList(
  env: NodeJS.ProcessEnv,
  network: DashboardNetwork | undefined,
  listenerHosts: Set<string>,
  port: number,
  auth: DashboardAuth | undefined,
): string {
  if (env.SERVER_ALLOWED_ORIGINS) return env.SERVER_ALLOWED_ORIGINS;
  if (!auth || !network?.originsEnabled) return "";
  return [
    ...(network.origins ?? []),
    ...[...listenerHosts].map((host) => `http://${host.includes(":") ? `[${host}]` : host}:${port}`),
    ...(listenerHosts.has("127.0.0.1") || listenerHosts.has("::1") ? [`http://localhost:${port}`] : []),
  ].join(",");
}

function parseAllowedOrigins(list: string): Set<string> {
  const origins = new Set<string>();
  for (const value of list.split(",").map((s) => s.trim()).filter(Boolean)) {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.hostname.includes("*") || url.username || url.password || (value !== url.origin && value !== `${url.origin}/`)) {
      throw new Error("SERVER_ALLOWED_ORIGINS must contain exact HTTP(S) origins, without paths or credentials");
    }
    origins.add(url.origin);
  }
  return origins;
}

// Reverse proxies must overwrite these headers with the public address.
// Browser WebSockets cannot set them; cross-origin HTTP scripts require
// a preflight, which lacks the spoofed values and is rejected. They do
// not authenticate non-browser callers or override an explicit list.
function forwardedOriginOf(request: Request, target: URL): string | null {
  const forwardedHost = request.headers.get("x-forwarded-host");
  const forwardedProtocol = request.headers.get("x-forwarded-proto") || target.protocol.slice(0, -1);
  if (!forwardedHost || /[\s,/\\?#@]/.test(forwardedHost) || !["http", "https"].includes(forwardedProtocol)) return null;
  return new URL(`${forwardedProtocol}://${forwardedHost}`).origin;
}

export async function createHttpAccess(env: NodeJS.ProcessEnv = process.env, auth?: DashboardAuth): Promise<HttpAccess> {
  const network = auth ? await auth.getNetwork() : undefined;
  return createHttpAccessPolicy(env, auth, network);
}

function createHttpAccessPolicy(env: NodeJS.ProcessEnv, auth?: DashboardAuth, network?: DashboardNetwork): HttpAccess {
  const hosts = resolveListenHosts(env, network);
  const hostname = hosts[0];
  const password = auth ? "" : env.SERVER_PASSWORD || "";
  // Release builds replace this exact process.env expression. An installed
  // binary must stay in production even without a runtime NODE_ENV variable.
  const development = process.env.NODE_ENV !== "production" && env.NODE_ENV !== "production";
  const loopback = (host: string) => host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
  const localHost = (host: string) => loopback(host) || (development && host.endsWith(".localhost"));
  if (!loopback(hostname) && !isIP(hostname)) throw new Error("SERVER_HOST must be an IP address or localhost");
  if (password && password.length < 8) throw new Error("SERVER_PASSWORD must contain at least 8 characters");

  const port = Number(env.SERVER_PORT) || 3117;
  const listenerHosts = resolveListenerHosts(hosts, auth);
  const origins = parseAllowedOrigins(configuredOriginList(env, network, listenerHosts, port, auth));
  const digest = (value: string) => createHash("sha256").update(value).digest();
  const expected = digest(`raceiq:${password}`);

  function allowsOrigin(origin: string, request: Request): boolean {
    try {
      const url = new URL(origin);
      if (url.origin !== origin || !["http:", "https:"].includes(url.protocol)) return false;
      // An explicit list replaces compatibility rules, independently of auth.
      if (env.RACEIQ_DESKTOP === "1" && origin === new URL(request.url).origin) return true;
      if (origins.size > 0) return origins.has(origin) || (!env.SERVER_ALLOWED_ORIGINS && development && (localHost(url.hostname) || listenerHosts.has(url.hostname)));
      const target = new URL(request.url);
      const forwardedOrigin = forwardedOriginOf(request, target);
      return (
        origin === target.origin ||
        // TLS termination can change the scheme seen by Bun, but not the
        // browser-facing authority.
        (target.protocol === "http:" && url.protocol === "https:" && url.host === target.host) ||
        origin === forwardedOrigin ||
        // A proxy may also rewrite Host. Browsers control Sec-Fetch-Site and
        // cannot set it from script; same-origin preserves that supported path.
        // Non-browser callers can forge it, as they already can omit Origin.
        request.headers.get("sec-fetch-site") === "same-origin" ||
        // Local development tools have dynamically assigned ports. .localhost
        // is reserved for loopback, unlike arbitrary domains resolving locally.
        (development && (localHost(url.hostname) || url.hostname === target.hostname))
      );
    } catch {
      return false;
    }
  }

  function isSignInCallback(request: Request, url: URL, host: string | null): boolean {
    if (request.method !== "GET") return false;
    if (url.pathname === "/api/auth/discord/callback") return true;
    return url.protocol === "http:"
      && url.hostname === "127.0.0.1" && url.port === String(port)
      && host === `127.0.0.1:${port}` && !url.username && !url.password
      && url.pathname === "/api/online/auth/callback";
  }

  async function authorizeUncached(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url);
    const host = request.headers.get("host");
    // Forwarded headers never bypass authentication or Host consistency.
    // Custom deployment hostnames remain usable without new configuration.
    // Host/Origin checks are browser protections, not remote authentication.
    if (host && host.toLowerCase() !== url.host.toLowerCase()) {
      return new Response("Forbidden", { status: 403 });
    }
    const signInCallback = isSignInCallback(request, url, host);
    if (!signInCallback && auth && outsideConfiguredOrigins(url)) return new Response("Forbidden", { status: 403 });
    const origin = request.headers.get("origin");
    if (origin !== null && !allowsOrigin(origin, request)) return new Response("Forbidden", { status: 403 });
    if (!origin && !signInCallback && isBlockedCrossSite(request, url.pathname)) return new Response("Forbidden", { status: 403 });
    if (signInCallback) return;
    // Browser preflight carries no credentials. Only trusted origins get past
    // the checks above; the subsequent actual request still needs authentication.
    // End preflight here: never forward an unauthenticated OPTIONS request
    // to static-file serving, Studio, or a WebSocket upgrade handler.
    if (origin && request.method === "OPTIONS" && request.headers.has("access-control-request-method")) return preflightResponse(request, origin);
    if (isPublicOverlayAccess(request, url.pathname) || isNativeRadioClient(request, url.pathname) || isStandingsShell(request, url.pathname)) return;
    if (auth) return sessionAuthorization(auth, request, url.pathname);
    return password ? passwordDenial(request) : undefined;
  }

  function outsideConfiguredOrigins(url: URL): boolean {
    if (origins.size === 0 || [...origins].some((value) => new URL(value).host === url.host)) return false;
    if (development && localHost(url.hostname)) return false;
    return !(env.RACEIQ_DESKTOP === "1" && ["localhost", "127.0.0.1", "::1"].includes(url.hostname));
  }

  function passwordDenial(request: Request): Response | undefined {
    const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(request.headers.get("authorization") || "");
    if (match && timingSafeEqual(digest(Buffer.from(match[1], "base64").toString("utf8")), expected)) return undefined;
    return new Response("Unauthorized", {
      status: 401,
      headers: { "WWW-Authenticate": 'Basic realm="RaceIQ", charset="UTF-8"', "Cache-Control": "no-store" },
    });
  }

  function authorize(request: Request): Promise<Response | undefined> {
    if (!requestListeners.has(request)) return authorizeUncached(request);
    const cached = sharedAuthorizationCache.get(request);
    if (cached) return cached;
    const pending = authorizeUncached(request);
    sharedAuthorizationCache.set(request, pending);
    return pending;
  }
  /** Public overlay reads pass `authorize` without a sign-in, so data that needs one asks here. */
  async function isSignedIn(request: Request): Promise<boolean> {
    if (!auth) return !password || !passwordDenial(request);
    const status = await auth.status(request);
    return !status.pending && (!status.protected || status.authenticated);
  }

  return { hostname, hosts, port, authorize, isSignedIn, allowsOrigin, usesSessions: !!auth };
}

export interface HttpAccess {
  hostname: string;
  hosts: string[];
  port: number;
  authorize(request: Request): Promise<Response | undefined>;
  isSignedIn(request: Request): Promise<boolean>;
  allowsOrigin(origin: string, request: Request): boolean;
  usesSessions: boolean;
}
let httpAccess: HttpAccess | undefined;
export function getHttpAccess(): HttpAccess {
  return httpAccess ??= createHttpAccessPolicy(process.env);
}
export async function configureHttpAccess(auth: DashboardAuth, port = Number(process.env.SERVER_PORT) || 3117) {
  httpAccess = await createHttpAccess({ ...process.env, SERVER_PORT: String(port) }, auth);
}
