import { execSync } from "node:child_process";
import { resolve, sep } from "node:path";
import { wsManager, type WSData } from "@raceiq/backend-core/runtime/websocket-manager";
import { MAX_IBT_BYTES } from "../imports/iracing-ibt";
import { IS_WINDOWS } from "@raceiq/runtime-config/platform/shell";
import { USER_VOICE_PACKS_DIR } from "@raceiq/shared/platform/runtime/data-paths";
import { serverReleaseFeatures } from "@raceiq/runtime-config/release-features";
import { gameAssetsDir } from "@raceiq/shared/platform/runtime/data-paths";
import { beginRequestAuthorization, endRequestAuthorization, httpAccess, withDirectLocalAiAccess, type HttpAccess } from "./http-access";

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

export interface HttpServerOptions {
  app: HttpApp;
  port: number;
  staticDir: string | null;
  devPublicDir: string | null;
  access?: HttpAccess;
  liveEngineerAudio?: boolean;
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

export function startHttpServer({ app, port, staticDir, devPublicDir, liveEngineerAudio = serverReleaseFeatures.liveSpotterEngineer, access = {
  ...httpAccess,
  authorize: (request) => httpAccess.authorize(request),
  allowsOrigin: (origin, request) => httpAccess.allowsOrigin(origin, request),
} }: HttpServerOptions): Bun.Server<WSData> {
  // Also disconnect already-open sockets after logout/password replacement,
  // including resets performed by another process against the shared DB.
  const sockets = new Map<Bun.ServerWebSocket<WSData>, Request>();
  const sessionCheck = setInterval(() => {
    if (!access.usesSessions) return;
    for (const [socket, request] of sockets) {
      endRequestAuthorization(request);
      void access
        .authorize(request)
        .then((denied) => {
          if (denied) socket.close(1008, "Authentication required");
        })
        .catch(() => socket.close(1008, "Authentication unavailable"));
    }
  }, 1000);
  sessionCheck.unref();
  const requests = new WeakMap<WSData, Request>();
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
      if (url.pathname === "/ws") {
        const data = { createdAt: Date.now(), devTelemetrySubscribed: false };
        requests.set(data, req);
        const upgraded = server.upgrade(req, { data });
        if (upgraded) return undefined as unknown as Response;
      }

      if (url.pathname.startsWith("/api") || url.pathname.startsWith("/studio-api")) {
        return withDirectLocalAiAccess(req, () => app.fetch(req));
      }

      if (url.pathname === "/audio/live-engineer" || url.pathname.startsWith("/audio/live-engineer/")) {
        if (!liveEngineerAudio) return new Response("Not Found", { status: 404 });
        const relative = url.pathname.slice("/audio/live-engineer/".length);
        if (!relative || relative.split("/").some((part) => !part || part === "." || part === "..")) {
          return new Response("Not Found", { status: 404 });
        }
        const filePath = resolve(USER_VOICE_PACKS_DIR, "live-engineer", ...relative.split("/"));
        if (!filePath.startsWith(resolve(USER_VOICE_PACKS_DIR, "live-engineer") + sep)) {
          return new Response("Not Found", { status: 404 });
        }
        const file = Bun.file(filePath);
        return await file.exists()
          ? new Response(file, { headers: { "Cache-Control": "public, max-age=3600" } })
          : new Response("Not Found", { status: 404 });
      }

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
      const pathname = decodeURIComponent(url.pathname);
      const gameAsset = pathname.startsWith("/car-images/f1/")
        ? { game: "f1-2025", relative: pathname.slice(1) }
        : pathname.startsWith("/car-images/ac-evo-")
          ? { game: "ac-evo", relative: pathname.slice(1) }
        : pathname.startsWith("/car-images/acc-")
          ? { game: "acc", relative: pathname.slice(1) }
          : pathname.startsWith("/car-images/")
            ? { game: "fm-2023", relative: pathname.slice(1) }
            : pathname.startsWith("/iracing-car-images/")
              ? { game: "iracing", relative: pathname.slice(1) }
              : null;
      if (devPublicDir && gameAsset) {
        const root = resolve(gameAssetsDir(gameAsset.game), "public");
        const filePath = resolve(root, gameAsset.relative);
        if (filePath.startsWith(`${root}${sep}`)) {
          const file = Bun.file(filePath);
          if (await file.exists()) return new Response(file);
        }
      }

      return app.fetch(req);
    },
    websocket: {
      open(ws) {
        const request = requests.get(ws.data);
        if (request) sockets.set(ws, request);
        wsManager.addClient(ws);
      },
      close(ws) {
        sockets.delete(ws);
        wsManager.removeClient(ws);
      },
      message(ws, msg) {
        wsManager.handleMessage(ws, typeof msg === "string" ? msg : Buffer.from(msg));
      },
    },
  });
  const stop = server.stop.bind(server);
  server.stop = (closeActiveConnections) => {
    clearInterval(sessionCheck);
    return stop(closeActiveConnections);
  };
  return server;
}
