import { LOCAL_SCENE_PATH } from "@raceiq/shared/platform/http/local-scene-path";
import { gameImagesPlugin } from "./game-images.ts";
import { paraglideAlias } from "./paraglide-alias.ts";
import { developmentDashboardHosts, startDashboardListeners } from "@raceiq/tooling/dev/dashboard-listeners";
import { DEV_PARAGLIDE_DIR, PRODUCTION_PARAGLIDE_DIR } from "@raceiq/tooling/dev/paraglide-paths";
import { spawn } from "node:child_process";
import type { ClientRequest, IncomingMessage } from "node:http";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { createLogger, defineConfig, type Plugin, type ProxyOptions, type ViteDevServer } from "vite";

const configuredServerTarget = process.env.PROXY_TARGET;
const serverTarget = configuredServerTarget ?? `http://${process.env.RACEIQ_DEV_SERVER_HOST ?? "localhost"}:${process.env.SERVER_PORT ?? "3117"}`;
const localAiProxyToken = configuredServerTarget ? undefined : process.env.DEV_LOCAL_AI_PROXY_TOKEN;
const portlessUrl = URL.parse(process.env.PORTLESS_URL ?? "");
const relayedDashboardPorts = new Set<number>();

const forwardDashboardOrigin: NonNullable<ProxyOptions["configure"]> = (proxy) => {
  const proofHeader = "x-raceiq-local-ai-proxy";
  const forward = (outgoing: ClientRequest, incoming: IncomingMessage) => {
    // changeOrigin rewrites Host to the backend. Preserve the browser-facing
    // authority for both HTTP and WebSocket requests, overwriting caller values.
    // Keep Origin intact so unrelated browser origins still fail validation.
    outgoing.setHeader("x-forwarded-host", incoming.headers.host ?? "");
    outgoing.setHeader("x-forwarded-proto", "http");
  };
  const forwardHttp = (outgoing: ClientRequest, incoming: IncomingMessage) => {
    forward(outgoing, incoming);
    outgoing.removeHeader(proofHeader);
    const { remoteAddress, remotePort } = incoming.socket;
    const throughPortless = portlessUrl?.protocol === "http:" && portlessUrl.hostname.endsWith(".localhost")
      && incoming.headers.host === portlessUrl.host;
    const directVite = incoming.headers.host === `127.0.0.1:${incoming.socket.localPort}`;
    const scene = LOCAL_SCENE_PATH.test(incoming.url ?? "");
    const practicePin = incoming.method === "POST" && incoming.url === "/api/practice/references/pin";
    const trustedRoute = scene || practicePin ? throughPortless || directVite
      : process.platform === "darwin" && throughPortless && incoming.url?.startsWith("/api/");
    if (localAiProxyToken && trustedRoute && remoteAddress === "127.0.0.1"
      && remotePort !== undefined && !relayedDashboardPorts.has(remotePort)) {
      outgoing.setHeader(proofHeader, localAiProxyToken);
    }
  };
  proxy.on("proxyReq", forwardHttp);
  proxy.on("proxyReqWs", (outgoing, incoming) => {
    forward(outgoing, incoming);
    outgoing.removeHeader(proofHeader);
  });
};

const paraglideBuildScript = path.resolve(import.meta.dirname, "../../packages/tooling/dev/paraglide-build.ts");
const clientPlatformRoot = path.resolve(import.meta.dirname, "../../packages/client-platform");
const devParaglideDir = path.join(clientPlatformRoot, DEV_PARAGLIDE_DIR);

function dashboardPortPlugin(): Plugin {
  let server: ViteDevServer | undefined;
  let stopListeners: (() => Promise<void>) | undefined;
  let listeners: Promise<void> | undefined;
  return {
    name: "raceiq-dashboard-port",
    apply: "serve",
    configResolved(config) {
      developmentDashboardHosts(process.env.RACEIQ_DEV_HTTP_HOSTS);
      // CLI overrides must not widen the listener to every interface.
      config.server.host = "127.0.0.1";
    },
    configureServer(instance) {
      server = instance;
      instance.httpServer?.once("listening", () => {
        const address = instance.httpServer?.address();
        if (!address || typeof address === "string") return;
        listeners = startDashboardListeners(address.port, developmentDashboardHosts(process.env.RACEIQ_DEV_HTTP_HOSTS), relayedDashboardPorts)
          .then((stop) => { stopListeners = stop; })
          .catch((error) => {
            instance.config.logger.error(String(error));
            // Refuse partial configuration instead of falling back to wildcard.
            process.exit(1);
          });
      });
      instance.httpServer?.once("close", () => { void listeners?.then(() => stopListeners?.()); });
    },
    async transformIndexHtml() {
      await listeners;
      const address = server?.httpServer?.address();
      if (!address || typeof address === "string") return [];
      // Portless has its own loopback-only port. Share Vite's actual listener,
      // including a CLI port override or a fallback chosen after a collision.
      return [{ tag: "meta", attrs: { name: "raceiq-dashboard-port", content: String(address.port) }, injectTo: "head" }];
    },
  };
}

function paraglideBuildPlugin(): Plugin {
  return {
    name: "raceiq-paraglide-build",
    apply: "build",
    async buildStart() {
      await new Promise<void>((resolve, reject) => {
        const child = spawn("bun", [paraglideBuildScript, "--client-root", clientPlatformRoot], { stdio: "inherit" });
        child.once("error", reject);
        child.once("exit", (code, signal) => {
          if (code === 0) resolve();
          else reject(new Error(`Paraglide build failed${signal ? ` (${signal})` : ` (${code})`}`));
        });
      });
    },
  };
}

function paraglideFullReloadPlugin(): Plugin {
  let reloadTimer: NodeJS.Timeout | undefined;
  return {
    name: "raceiq-paraglide-full-reload",
    apply: "serve",
    handleHotUpdate({ file, server }) {
      const relativePath = path.relative(devParaglideDir, file);
      if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) return;
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        reloadTimer = undefined;
        server.ws.send({ type: "full-reload", path: "*" });
      }, 50);
      return [];
    },
  };
}

// Deduplicate proxy error logs — show once, then suppress repeats
const logger = createLogger();
const origWarn = logger.warn.bind(logger);
let lastProxyError = "";
let proxyErrorCount = 0;
logger.warn = (msg, options) => {
  if (typeof msg === "string" && msg.includes("proxy error")) {
    const key = msg.slice(0, 60);
    if (key === lastProxyError) {
      proxyErrorCount++;
      return;
    }
    if (proxyErrorCount > 0) {
      origWarn(`  (repeated ${proxyErrorCount} more times)`, options);
    }
    lastProxyError = key;
    proxyErrorCount = 0;
  }
  origWarn(msg, options);
};

const appPlugins = (isBuild: boolean, productionReactServe: boolean) => [
  dashboardPortPlugin(),
  paraglideFullReloadPlugin(),
  ...(productionReactServe ? [] : [devtools()]),
  tanstackRouter({ autoCodeSplitting: isBuild }),
  react(),
  tailwindcss(),
  gameImagesPlugin(),
  ...(isBuild ? [paraglideBuildPlugin()] : []),
];

const devServer = () => ({
  open: false,
  port: parseInt(process.env.PORT || "5173", 10),
  host: "127.0.0.1",
  watch: {
    // Tests, typechecks and builds rewrite thousands of files here; watching them stalls every proxied request.
    ignored: [`**/${PRODUCTION_PARAGLIDE_DIR}/**`, "**/project.inlang/.cache/paraglide-*/**"],
  },
  proxy: {
    "/ws": { target: serverTarget, changeOrigin: true, ws: true, configure: forwardDashboardOrigin },
    "/audio/live-engineer": {
      target: serverTarget,
      changeOrigin: true,
      configure: forwardDashboardOrigin,
    },
    "/api": {
      target: serverTarget,
      changeOrigin: true,
      ws: true,
      configure: forwardDashboardOrigin,
    },
    // Dev-only Mastra Studio API (packages/backend-core/runtime/dev-studio.ts) — Studio reads it
    // through the portless hostname, so Vite must forward it to the server.
    "/studio-api": {
      target: serverTarget,
      changeOrigin: true,
      ws: true,
      configure: forwardDashboardOrigin,
    },
  },
});

export default defineConfig(({ command }) => {
  const isBuild = command === "build";
  const productionReactServe = !isBuild && process.env.NODE_ENV === "production";

  return {
    envDir: path.resolve(import.meta.dirname, "../.."),
    envPrefix: ["VITE_", "RACEIQ_"],
    plugins: appPlugins(isBuild, productionReactServe),
    customLogger: logger,
    worker: { format: "es" },
    define: {
      // Use the page origin so API and WebSocket share the same session cookie.
      __RACEIQ_DEV_WS_TARGET__: "undefined",
      // Production React clears DEV, but the served app still needs its dev routes and dashboard port.
      ...(productionReactServe ? { "import.meta.env.DEV": "true" } : {}),
    },
    resolve: {
      // Keep React and renderer on one module instance in Bun workspaces. Without
      // dedupe, Vite can resolve peer dependencies through different .bun paths,
      // leaving React hooks bound to a dispatcher the renderer does not set.
      dedupe: [
        "react",
        "react-dom",
        "@assistant-ui/core",
        "@assistant-ui/store",
        "@assistant-ui/tap",
        "assistant-stream",
      ],
      alias: [
        ...(isBuild ? [] : [paraglideAlias(devParaglideDir)]),
        { find: "@", replacement: path.resolve(import.meta.dirname, "src") },
      ],
    },
    build: {
      chunkSizeWarningLimit: 2000,
    },
    server: devServer(),
  };
});
