import { client, DB_PATH, readClient } from "@raceiq/db";
import { DashboardAuth } from "@raceiq/backend-core/runtime/dashboard-auth";
import { wsManager, type WSData } from "@raceiq/backend-core/runtime/websocket-manager";
import { beginRequestAuthorization, createHttpAccess, type HttpAccess } from "../runtime/http-access";
import { asMainRequest } from "../runtime/main-request";
import type { LiveWorkerData } from "./protocol";

export interface LiveSocket {
  port: number;
  stop(): Promise<void>;
}

function serve(access: HttpAccess, mainHttpPort: number, hostname: string, port: number): Bun.Server<WSData> {
  return Bun.serve<WSData>({
    port,
    hostname,
    idleTimeout: 255,
    async fetch(request, server) {
      const mainRequest = asMainRequest(request, mainHttpPort);
      beginRequestAuthorization(mainRequest, server);
      const denied = await access.authorize(mainRequest);
      if (denied) return denied;
      if (new URL(request.url).pathname !== "/ws") return new Response("Not Found", { status: 404 });
      const data = { createdAt: Date.now(), devTelemetrySubscribed: false, telemetryOnly: true };
      if (server.upgrade(request, { data })) return undefined as unknown as Response;
      return new Response("Upgrade Required", { status: 426 });
    },
    websocket: {
      open: (ws) => wsManager.addClient(ws),
      close: (ws) => wsManager.removeClient(ws),
      message() {},
    },
  });
}

export async function startLiveSocket({ mainHttpPort, authenticated }: LiveWorkerData): Promise<LiveSocket> {
  const auth = authenticated ? await DashboardAuth.create(client, DB_PATH, process.env, false, readClient) : undefined;
  const access = await createHttpAccess({ ...process.env, SERVER_PORT: String(mainHttpPort) }, auth);
  const primary = serve(access, mainHttpPort, access.hostname, 0);
  const port = primary.port!;
  const servers = [primary];
  for (const hostname of access.hosts.slice(1)) {
    try {
      servers.push(serve(access, mainHttpPort, hostname, port));
    } catch (error) {
      console.error(`[LiveWorker] Live socket unavailable on ${hostname}:${port}; clients there use /ws:`, error);
    }
  }
  return { port, stop: async () => { await Promise.all(servers.map((server) => server.stop(true))); } };
}
