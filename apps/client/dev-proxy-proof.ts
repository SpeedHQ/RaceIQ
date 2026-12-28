import { LOCAL_SCENE_PATH } from "@raceiq/shared/platform/http/local-scene-path";

/** The development proxy may attach its server-owned proof only on local ingress. */
export interface LocalProxyProofRequest {
  transport: "http" | "websocket";
  platform: string;
  path: string;
  host: string | undefined;
  origin: string | undefined;
  localPort: number | undefined;
  remoteAddress: string | undefined;
  remotePort: number | undefined;
  portlessUrl: URL | null;
  relayedDashboardPorts: ReadonlySet<number>;
}

export function shouldForwardLocalAiProof(request: LocalProxyProofRequest): boolean {
  const { transport, platform, path, host, origin, localPort, remoteAddress, remotePort, portlessUrl, relayedDashboardPorts } = request;
  if (remoteAddress !== "127.0.0.1" || remotePort === undefined || relayedDashboardPorts.has(remotePort)) return false;
  const throughPortless = portlessUrl?.protocol === "http:" && portlessUrl.hostname.endsWith(".localhost")
    && host === portlessUrl.host;
  if (transport === "websocket") {
    // Only voice recognition passes a question to the local subscription
    // provider. Other websocket routes must not receive the proof.
    return platform === "darwin" && !!throughPortless
      && path.split("?")[0] === "/api/voice-chat/listen" && origin === portlessUrl.origin;
  }
  const directVite = host === `127.0.0.1:${localPort}`;
  const scene = LOCAL_SCENE_PATH.test(path);
  return scene ? !!throughPortless || directVite : platform === "darwin" && !!throughPortless && path.startsWith("/api/");
}
