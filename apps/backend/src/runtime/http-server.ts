import { execSync } from "node:child_process";
import { resolve, sep } from "node:path";
import { wsManager, type WSData } from "@raceiq/backend-core/runtime/websocket-manager";
import { isRadioAudioClient, RADIO_AUDIO_MAIN_PATH, type RadioAudioClient } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { radioWorker } from "./radio";
import { voiceChatListen } from "./voice-chat";
import { MAX_IBT_BYTES } from "../imports/iracing-ibt";
import { IS_WINDOWS } from "@raceiq/runtime-config/platform/shell";
import { carImageOwner } from "@raceiq/shared/games/car-image-owner";
import type { GameId } from "@raceiq/shared/games/ids";
import { assetPackManifest, gamePackRoot } from "@raceiq/shared/platform/runtime/asset-packs";
import { gameAssetsDir } from "@raceiq/shared/platform/runtime/data-paths";
import { beginRequestAuthorization, getHttpAccess, withDirectLocalAiAccess, type HttpAccess } from "./http-access";

type HttpApp = {
  fetch: (request: Request) => Response | Promise<Response>;
};

export function staticAssetHeaders(filePath: string): HeadersInit | undefined {
  if (!filePath.endsWith(".gz")) return undefined;
  const contentPath = filePath.slice(0, -".gz".length);
  return {
    "content-encoding": "gzip",
    "content-type": contentPath.endsWith(".json") ? "application/json" : "application/octet-stream",
  };
}

interface HttpServerOptions {
  app: HttpApp;
  port: number;
  staticDir: string | null;
  devPublicDir: string | null;
  access?: HttpAccess;
}

/** Folders that can hold one game's car images; a packed build has only the installed pack. */
function carImageRoots(gameId: GameId, staticDir: string | null, devPublicDir: string | null): string[] {
  if (assetPackManifest()) {
    const root = gamePackRoot(gameId);
    return root ? [resolve(root, "public")] : [];
  }
  if (staticDir) return [staticDir];
  return devPublicDir ? [devPublicDir, resolve(gameAssetsDir(gameId), "public")] : [];
}

async function carImageResponse(pathname: string, roots: readonly string[]): Promise<Response> {
  for (const root of roots) {
    const filePath = resolve(root, pathname.slice(1));
    if (!filePath.startsWith(`${root}${sep}`)) continue;
    const file = Bun.file(filePath);
    if (await file.exists()) return new Response(file, { headers: { "X-RaceIQ": "1" } });
  }
  // The image can arrive with its asset pack, so browsers must ask again.
  return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store", "X-RaceIQ": "1" } });
}

export function clearHttpPort(port: number): void {
  try {
    if (IS_WINDOWS) {
      execSync(`powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort ${port} -State Listen -EA 0 | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -EA 0 }"`, {
        stdio: "ignore",
        windowsHide: true,
      });
    } else {
      execSync(`lsof -tiTCP:${port} -sTCP:LISTEN | xargs kill -9`, { stdio: "ignore" });
    }
  } catch {
    // Nothing was listening — that's fine.
  }
}

export function startHttpServer({ app, port, staticDir, devPublicDir, access = {
  ...getHttpAccess(),
  authorize: (request) => getHttpAccess().authorize(request),
  isSignedIn: (request) => getHttpAccess().isSignedIn(request),
  allowsOrigin: (origin, request) => getHttpAccess().allowsOrigin(origin, request),
} }: HttpServerOptions): Bun.Server<WSData> {
  const listenSockets = new WeakSet<WSData>();
  const radioSockets = new WeakMap<WSData, RadioAudioClient>();
  const server = Bun.serve<WSData>({
    port,
    hostname: access.hostname,
    idleTimeout: 255,
    // Bun otherwise terminates uploads above its 128 MiB default before Hono
    // can stream them to disk or return the route's structured size error.
    maxRequestBodySize: MAX_IBT_BYTES,
    async fetch(req, server) {
      beginRequestAuthorization(req, server);
      const denied = await access.authorize(req);
      if (denied) return denied;
      const url = new URL(req.url);
      // Online account/transfer controls are local-only, even when telemetry
      // endpoints intentionally listen on LAN interfaces.
      if (url.pathname === "/api/online" || url.pathname.startsWith("/api/online/")) {
        const peer = server.requestIP(req)?.address;
        if (peer !== "127.0.0.1" && peer !== "::1" && peer !== "::ffff:127.0.0.1") {
          return Response.json({ error: { code: "invalid_request", retryable: false, retryAfter: null } }, { status: 403 });
        }
      }
      if (url.pathname === "/ws") {
        // `/ws` is a public overlay read (PUBLIC_OVERLAY_READS), so open sockets need no session recheck.
        const upgraded = server.upgrade(req, { data: {
          createdAt: Date.now(), devTelemetrySubscribed: false, conversationAccess: await access.isSignedIn(req),
        } });
        if (upgraded) return undefined as unknown as Response;
      }

      if (url.pathname === "/api/voice-chat/listen") {
        const data: WSData = { createdAt: Date.now(), devTelemetrySubscribed: false };
        listenSockets.add(data);
        if (withDirectLocalAiAccess(req, () => server.upgrade(req, { data }))) return undefined as unknown as Response;
      }

      if (url.pathname === RADIO_AUDIO_MAIN_PATH) {
        const client = url.searchParams.get("client");
        if (!isRadioAudioClient(client)) return new Response("Unknown client", { status: 400 });
        const data: WSData = { createdAt: Date.now(), devTelemetrySubscribed: false };
        radioSockets.set(data, client);
        if (server.upgrade(req, { data })) return undefined as unknown as Response;
        return new Response("Upgrade Required", { status: 426 });
      }

      if (url.pathname.startsWith("/api") || url.pathname.startsWith("/studio-api")) {
        return withDirectLocalAiAccess(req, () => app.fetch(req));
      }

      const imageOwner = carImageOwner(url.pathname);
      if (imageOwner) return carImageResponse(decodeURIComponent(url.pathname), carImageRoots(imageOwner, staticDir, devPublicDir));

      if (staticDir) {
        const pathname = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
        const filePath = resolve(staticDir, pathname.slice(1));
        if (filePath.startsWith(staticDir)) {
          const file = Bun.file(filePath);
          if (await file.exists()) {
            return new Response(file, { headers: { ...staticAssetHeaders(filePath), "X-RaceIQ": "1" } });
          }
        }
        return new Response(Bun.file(resolve(staticDir, "index.html")), { headers: { "X-RaceIQ": "1" } });
      }

      if (process.env.NODE_ENV !== "production" && url.pathname === "/") {
        const origin = req.headers.get("origin");
        return new Response("ok", {
          status: 200,
          headers: origin
            ? {
                "access-control-allow-origin": origin,
                "access-control-allow-credentials": "true",
                vary: "Origin",
              }
            : undefined,
        });
      }

      if (devPublicDir) {
        const pathname = decodeURIComponent(url.pathname);
        const filePath = resolve(devPublicDir, pathname.slice(1));
        if (filePath.startsWith(devPublicDir)) {
          const file = Bun.file(filePath);
          if (await file.exists()) {
            return new Response(file);
          }
        }
      }
      return app.fetch(req);
    },
    websocket: {
      open(ws) {
        const radioClient = radioSockets.get(ws.data);
        if (radioClient) radioWorker.relay.open(ws, radioClient);
        else if (listenSockets.has(ws.data)) voiceChatListen.open(ws);
        else wsManager.addClient(ws);
      },
      close(ws) {
        if (radioSockets.has(ws.data)) radioWorker.relay.close(ws);
        else if (listenSockets.has(ws.data)) voiceChatListen.close(ws);
        else wsManager.removeClient(ws);
      },
      message(ws, msg) {
        if (radioSockets.has(ws.data)) return radioWorker.relay.message(ws, msg);
        if (listenSockets.has(ws.data)) return voiceChatListen.message(ws, msg);
        wsManager.handleMessage(ws, typeof msg === "string" ? msg : Buffer.from(msg));
      },
    },
  });
  return server;
}
