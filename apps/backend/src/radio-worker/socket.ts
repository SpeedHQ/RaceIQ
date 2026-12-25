import { isRadioAudioClient, RADIO_AUDIO_DIRECT_PATH, RADIO_AUDIO_MAIN_PATH, type RadioAudioClient } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { asMainRequest } from "../runtime/main-request";
import { parseReadiness, unsentSocketMs, type RadioClient, type RadioClients } from "./clients";
import type { RadioAccessRequest } from "./protocol";

export interface RadioSocket {
  port: number;
  stop(): Promise<void>;
}

interface RadioSocketOptions {
  hosts: readonly string[];
  mainHttpPort: number;
  clients: RadioClients;
  /** Main's answer: the status to reject with, or null to accept. */
  authorize(request: RadioAccessRequest): Promise<number | null>;
}

interface RadioSocketData {
  kind: RadioAudioClient;
  client: RadioClient | null;
}

function serve({ mainHttpPort, clients, authorize }: RadioSocketOptions, hostname: string, port: number): Bun.Server<RadioSocketData> {
  return Bun.serve<RadioSocketData>({
    port,
    hostname,
    idleTimeout: 255,
    async fetch(request, server) {
      const url = new URL(request.url);
      if (url.pathname !== RADIO_AUDIO_DIRECT_PATH) return new Response("Not Found", { status: 404 });
      const mainRequest = asMainRequest(request, mainHttpPort, RADIO_AUDIO_MAIN_PATH);
      const deniedStatus = await authorize({
        url: mainRequest.url,
        headers: [...mainRequest.headers],
        address: server.requestIP(request)?.address ?? "",
      });
      if (deniedStatus !== null) return new Response(null, { status: deniedStatus });
      const kind = url.searchParams.get("client");
      if (!isRadioAudioClient(kind)) return new Response("Unknown client", { status: 400 });
      if (server.upgrade(request, { data: { kind, client: null } })) return undefined as unknown as Response;
      return new Response("Upgrade Required", { status: 426 });
    },
    websocket: {
      open(ws) {
        ws.data.client = clients.connect(ws.data.kind, {
          sendText: (text) => { ws.send(text); },
          sendPacket: (packet) => { ws.send(packet); },
          unsentMs: () => unsentSocketMs(ws),
        });
      },
      message(ws, message) {
        const ready = parseReadiness(message);
        if (ready !== null && ws.data.client) clients.setReady(ws.data.client, ready);
      },
      close(ws) {
        if (ws.data.client) clients.disconnect(ws.data.client);
      },
    },
  });
}

export function startRadioSocket(options: RadioSocketOptions): RadioSocket {
  const [hostname, ...others] = options.hosts;
  if (hostname === undefined) throw new Error("No listener address");
  const primary = serve(options, hostname, 0);
  const port = primary.port!;
  const servers = [primary];
  for (const other of others) {
    try {
      servers.push(serve(options, other, port));
    } catch (error) {
      console.error(`[RadioWorker] Audio socket unavailable on ${other}:${port}; clients there use the main socket:`, error);
    }
  }
  return { port, stop: async () => { await Promise.all(servers.map((server) => server.stop(true))); } };
}
