import { Worker } from "node:worker_threads";
import type { ServerWebSocket } from "bun";
import { wsManager, type WSData } from "@raceiq/backend-core/runtime/websocket-manager";
import type { LiveEngineerDeliveryStatusV3, LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { RADIO_AUDIO_DIRECT_PATH, RADIO_AUDIO_MAIN_PATH, type RadioAudioClient } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import type { LiveEngineerTtsEngine, PrewarmedSpeechListener } from "@raceiq/live-engineer/server";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import app from "../../../src/routes/index";
import { createHttpAccess } from "../../../src/runtime/http-access";
import { startHttpServer } from "../../../src/runtime/http-server";
import { radioWorker } from "../../../src/runtime/radio";
import { AudioClient, audioUrl } from "./audio-client";

const WAIT_TIMEOUT_MS = 10_000;

let lineCount = 0;
export function voiceLine(fields: Pick<LiveEngineerVoiceLineMessageV3, "family" | "segmentIds" | "text"> & { expiresSessionTimeMs?: number }): LiveEngineerVoiceLineMessageV3 {
  lineCount++;
  return {
    type: "live-engineer-voice-line",
    protocolVersion: 3,
    gameId: "iracing",
    deliveryId: `delivery-${lineCount}`,
    decisionId: `decision-${lineCount}`,
    mode: "automatic",
    priority: fields.family === "spotter" ? "high" : "normal",
    sourceSequence: lineCount,
    sessionId: "session-1",
    timelineEpoch: 1,
    createdSessionTimeMs: 0,
    expiresSessionTimeMs: 60_000,
    sentAtUnixMs: Date.now(),
    ...fields,
  };
}

export const spotterLine = (text: string) => voiceLine({ family: "spotter", segmentIds: ["spotter.car-left"], text });

/** The real HTTP server and radio worker, with speech the test controls. */
export async function startRadioHarness({ env = {}, engine }: { env?: NodeJS.ProcessEnv; engine?: LiveEngineerTtsEngine } = {}) {
  const saved = loadSettings({ syncLaunchOnLogin: false });
  saveSettings({ ...saved, radioSpotterEnabled: true, radioRaceEngineerEnabled: true, radioStaticEnabled: false, radioGameCallouts: {} });
  const access = await createHttpAccess({ NODE_ENV: "production", SERVER_HOST: "127.0.0.1", ...env });
  const server = startHttpServer({ app, port: 0, staticDir: null, devPublicDir: null, access });
  const mainPort = server.port!;
  const speech = new Map<string, ArrayBuffer | Promise<ArrayBuffer>>();
  const statuses: LiveEngineerDeliveryStatusV3[] = [];
  const speaking: boolean[] = [];
  const workers: Worker[] = [];
  const clients: AudioClient[] = [];
  let prewarmed: PrewarmedSpeechListener | null = null;
  let listening = false;

  const uiSocket = {
    data: { createdAt: Date.now(), devTelemetrySubscribed: false } satisfies WSData,
    send(text: string) {
      const message = JSON.parse(text) as { type: string; speaking: boolean };
      if (message.type === "live-engineer-radio-state") speaking.push(message.speaking);
    },
    close() {},
  } as unknown as ServerWebSocket<WSData>;
  wsManager.addClient(uiSocket);

  radioWorker.launch({
    mainHttpPort: mainPort,
    hosts: ["127.0.0.1"],
    authorize: access.authorize,
    createWorker(data) {
      const worker = new Worker(new URL("../../../src/radio-worker/entry.ts", import.meta.url), { workerData: data });
      workers.push(worker);
      return worker;
    },
    async synthesize(text, signal) {
      if (engine) {
        const take = await engine.synthesize(text, signal);
        if (!take.ok) throw new Error(take.reason);
        return take.wav;
      }
      const wav = await speech.get(text);
      if (!wav) throw new Error("not-running");
      return wav.slice(0);
    },
    subscribePrewarmed(listener) {
      prewarmed = listener;
      return () => { prewarmed = null; };
    },
    onStatus: (status) => statuses.push(status),
    onListeningChange: (next) => { listening = next; },
  });

  const waitFor = async (condition: () => boolean, what: string): Promise<void> => {
    const deadline = performance.now() + WAIT_TIMEOUT_MS;
    while (!condition()) {
      if (performance.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
      await Bun.sleep(2);
    }
  };
  const track = (url: string): AudioClient => {
    const client = new AudioClient(url);
    clients.push(client);
    return client;
  };
  const connectMain = async (kind: RadioAudioClient): Promise<AudioClient> => {
    const client = track(audioUrl(mainPort, RADIO_AUDIO_MAIN_PATH, kind));
    await client.format();
    return client;
  };
  const directPort = async (): Promise<number> => {
    const probe = track(audioUrl(mainPort, RADIO_AUDIO_MAIN_PATH, "browser"));
    const { port } = await probe.endpoint();
    await probe.close();
    if (port === null) throw new Error("Radio worker has no direct socket");
    return port;
  };

  return {
    mainPort,
    speech,
    statuses,
    speaking,
    workers,
    connectMain,
    directPort,
    waitFor,
    prewarm: (text: string, wav: ArrayBuffer) => prewarmed!.ready(text, wav),
    waitForListening: (expected: boolean) => waitFor(() => listening === expected, `listening ${expected}`),
    async connectDirect(kind: RadioAudioClient): Promise<AudioClient> {
      const client = track(audioUrl(await directPort(), RADIO_AUDIO_DIRECT_PATH, kind));
      await client.format();
      return client;
    },
    waitForStatus: (deliveryId: string, status: LiveEngineerDeliveryStatusV3["status"]) =>
      waitFor(() => statuses.some((entry) => entry.deliveryId === deliveryId && entry.status === status), `${deliveryId} ${status}`),
    async stop(): Promise<void> {
      await Promise.all(clients.map((client) => client.close()));
      await radioWorker.shutDown();
      wsManager.removeClient(uiSocket);
      await server.stop(true);
      saveSettings(saved);
    },
  };
}

export type RadioHarness = Awaited<ReturnType<typeof startRadioHarness>>;
