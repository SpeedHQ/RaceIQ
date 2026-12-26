import type { ServerWebSocket } from "bun";
import { MessageChannel, Worker, type MessagePort } from "node:worker_threads";
import { Effect, Fiber } from "effect";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import type { LiveEngineerDeliveryStatusV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { RADIO_AUDIO_MAX_UNSENT_MS, RADIO_AUDIO_PROTOCOL_VERSION, type RadioAudioClient, type RadioAudioEndpointMessageV1 } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import type { PrewarmedSpeechListener } from "@raceiq/live-engineer/server";
import type { RadioAnswerEnd, RadioStationSettings } from "@raceiq/live-engineer/server/radio";
import { IS_COMPILED } from "@raceiq/runtime-config/paths";
import { loadSettings, subscribeSettingsSaved } from "@raceiq/runtime-config/settings";
import { beginRequestAuthorization, httpAccess } from "../runtime/http-access";
import { superviseWorker, type WorkerRun } from "../runtime/worker-supervisor";
import { parseReadiness, unsentSocketMs } from "./clients";
import { RadioProducer } from "./producer";
import type { MainToRadio, RadioAccessRequest, RadioToMain, RadioWorkerData } from "./protocol";

const STOP_TIMEOUT_MS = 5_000;
const SERVICE_RESTART = 1012;

interface RadioWorkerOptions {
  /** Resolves a WAV the caller no longer needs; rejects when speech is unavailable. */
  synthesize(text: string, signal: AbortSignal): Promise<ArrayBuffer>;
  /** Reports speech synthesized ahead of time, starting with what exists now. */
  subscribePrewarmed(listener: PrewarmedSpeechListener): () => void;
  /** Statuses of lines this thread produced. */
  onStatus(status: LiveEngineerDeliveryStatusV3): void;
  onListeningChange?(listening: boolean): void;
  /** The callout or announcement playing now, or null when an answer may play. */
  onCalloutChange?(text: string | null): void;
  onAnswerEnd?(id: string, status: RadioAnswerEnd): void;
  createWorker?(data: RadioWorkerData): Worker;
  /** Port clients use for the backend. */
  mainHttpPort?: number;
  hosts?: readonly string[];
  authorize?(request: Request): Promise<Response | undefined>;
}

type RadioSocketConnection = ServerWebSocket<unknown>;
type RadioMessageHandlers = { [Type in RadioToMain["type"]]: (message: Extract<RadioToMain, { type: Type }>) => void };

function createRadioWorker(data: RadioWorkerData): Worker {
  return new Worker(IS_COMPILED ? "./apps/backend/src/radio-worker/entry.ts" : new URL("./entry.ts", import.meta.url), { workerData: data });
}

function stationSettings(): RadioStationSettings {
  const { radioVolume, radioStaticEnabled, radioQuestionAudioEnabled, radioSpotterEnabled, radioRaceEngineerEnabled, radioStationaryCalloutsEnabled, radioGameCallouts } =
    loadSettings({ syncLaunchOnLogin: false });
  return { radioVolume, radioStaticEnabled, radioQuestionAudioEnabled, radioSpotterEnabled, radioRaceEngineerEnabled, radioStationaryCalloutsEnabled, radioGameCallouts };
}

/** Audio clients on the main HTTP port. They learn the direct port here and get the stream relayed until they leave. */
class RadioRelay {
  private readonly ids = new Map<RadioSocketConnection, { id: number; client: RadioAudioClient }>();
  private readonly attached = new Map<number, RadioSocketConnection>();
  private nextId = 0;
  private worker: { post(message: MainToRadio): void; socketPort: number | null } | null = null;

  /** Clients that arrive while no worker is ready wait here for the next one. */
  workerReady(worker: { post(message: MainToRadio): void; socketPort: number | null }): void {
    this.worker = worker;
    for (const ws of this.ids.keys()) this.attach(ws);
  }

  workerLost(): void {
    this.worker = null;
    for (const ws of [...this.attached.values()]) ws.close(SERVICE_RESTART, "Radio restarting");
  }

  open(ws: RadioSocketConnection, client: RadioAudioClient): void {
    this.ids.set(ws, { id: this.nextId++, client });
    this.attach(ws);
  }

  message(ws: RadioSocketConnection, message: string | Uint8Array): void {
    const ready = parseReadiness(message);
    const relay = this.ids.get(ws);
    if (ready !== null && relay && this.attached.has(relay.id)) this.worker?.post({ type: "relay-ready", id: relay.id, ready });
  }

  close(ws: RadioSocketConnection): void {
    const relay = this.ids.get(ws);
    this.ids.delete(ws);
    if (relay && this.attached.delete(relay.id)) this.worker?.post({ type: "relay-close", id: relay.id });
  }

  closeAll(): void {
    for (const ws of [...this.ids.keys()]) ws.close(SERVICE_RESTART, "Radio stopped");
  }

  sendText(id: number, text: string): void {
    this.attached.get(id)?.send(text);
  }

  sendPacket(id: number, packet: Uint8Array<ArrayBuffer>): void {
    this.worker?.post({ type: "relay-taken", id });
    const ws = this.attached.get(id);
    if (ws && unsentSocketMs(ws) <= RADIO_AUDIO_MAX_UNSENT_MS) ws.send(packet);
  }

  private attach(ws: RadioSocketConnection): void {
    const relay = this.ids.get(ws);
    if (!relay || !this.worker) return;
    this.attached.set(relay.id, ws);
    ws.send(JSON.stringify({ type: "audio-endpoint", protocolVersion: RADIO_AUDIO_PROTOCOL_VERSION, port: this.worker.socketPort } satisfies RadioAudioEndpointMessageV1));
    this.worker.post({ type: "relay-open", ...relay });
  }
}

/** Runs one worker until it exits. */
class RadioWorkerRun implements WorkerRun {
  readonly exited: Promise<void>;
  private readonly worker: Worker;
  private readonly options: RadioWorkerOptions;
  private readonly mainHttpPort: number;
  private readonly relay: RadioRelay;
  private readonly producer: RadioProducer;
  private readonly synthesizing = new Map<number, AbortController>();
  private readonly unsubscribes: (() => void)[];
  private alive = true;
  private stopping = false;

  constructor(worker: Worker, options: RadioWorkerOptions, mainHttpPort: number, relay: RadioRelay, producer: RadioProducer) {
    this.worker = worker;
    this.options = options;
    this.mainHttpPort = mainHttpPort;
    this.relay = relay;
    this.producer = producer;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.exited = promise;
    worker.on("message", (message: RadioToMain) => (this.handlers[message.type] as (message: RadioToMain) => void)(message));
    worker.on("error", (error) => console.error("[RadioWorker] Worker failed:", error));
    worker.on("exit", (code) => { this.cleanUp(code); resolve(); });
    this.unsubscribes = [
      subscribeSettingsSaved(() => this.post({ type: "settings", settings: stationSettings() })),
      options.subscribePrewarmed({
        ready: (text, wav) => this.post({ type: "prewarmed", text, wav }),
        cleared: () => this.post({ type: "prewarmed-cleared" }),
      }),
    ];
    producer.connect((message) => this.post(message));
  }

  stop(): void {
    this.stopping = true;
    this.post({ type: "stop" });
  }

  terminate(): void {
    void this.worker.terminate();
  }

  post(message: MainToRadio, transfer?: Parameters<Worker["postMessage"]>[1]): void {
    if (this.alive) this.worker.postMessage(message, transfer);
  }

  private readonly handlers: RadioMessageHandlers = {
    ready: (message) => this.relay.workerReady({ post: (relayed) => this.post(relayed), socketPort: message.socketPort }),
    status: (message) => this.producer.receive(message.status),
    speaking: (message) => wsManager.setRadioSpeaking(message.speaking),
    callout: (message) => this.options.onCalloutChange?.(message.text),
    "answer-end": (message) => this.options.onAnswerEnd?.(message.id, message.status),
    listening: (message) => this.options.onListeningChange?.(message.listening),
    synthesize: (message) => { void this.synthesize(message.id, message.text); },
    "synthesize-abort": (message) => this.synthesizing.get(message.id)?.abort(),
    access: (message) => { void this.authorize(message.id, message.request); },
    "relay-text": (message) => this.relay.sendText(message.id, message.text),
    "relay-packet": (message) => this.relay.sendPacket(message.id, message.packet),
    log: (message) => console[message.level](message.text),
    stopped: () => this.terminate(),
  };

  private async synthesize(id: number, text: string): Promise<void> {
    const abort = new AbortController();
    this.synthesizing.set(id, abort);
    try {
      const wav = await this.options.synthesize(text, abort.signal);
      if (!abort.signal.aborted) this.post({ type: "speech", id, wav }, [wav]);
    } catch (error) {
      if (!abort.signal.aborted) this.post({ type: "speech-failed", id, error: error instanceof Error ? error.message : String(error) });
    } finally {
      this.synthesizing.delete(id);
    }
  }

  private async authorize(id: number, { url, headers, address }: RadioAccessRequest): Promise<void> {
    let deniedStatus: number | null = 403;
    try {
      const request = new Request(url, { headers });
      beginRequestAuthorization(request, {
        port: this.mainHttpPort,
        requestIP: () => ({ address, family: address.includes(":") ? "IPv6" : "IPv4", port: 0 }),
      });
      const denied = await (this.options.authorize ?? httpAccess.authorize)(request);
      deniedStatus = denied?.status ?? null;
    } catch (error) {
      console.error("[RadioWorker] Audio socket authorization failed:", error);
    }
    this.post({ type: "access-result", id, deniedStatus });
  }

  private cleanUp(code: number): void {
    this.alive = false;
    if (!this.stopping) console.error(`[RadioWorker] Worker exited unexpectedly (${code}); restarting`);
    for (const unsubscribe of this.unsubscribes) unsubscribe();
    for (const abort of this.synthesizing.values()) abort.abort();
    wsManager.setRadioSpeaking(false);
    this.options.onListeningChange?.(false);
    this.options.onCalloutChange?.(null);
    this.producer.connect(null);
    this.relay.workerLost();
  }
}

/** Keeps the radio worker running and connects this thread, the live worker and the audio clients to it. */
export class RadioWorkerHost {
  /** Lines and beeps produced on this thread. */
  readonly producer = new RadioProducer((status) => this.options?.onStatus(status));
  readonly relay = new RadioRelay();
  private options: RadioWorkerOptions | null = null;
  private supervisor: Fiber.Fiber<void> | null = null;
  private run: RadioWorkerRun | null = null;
  private readonly workerChanged = new Set<() => void>();

  launch(options: RadioWorkerOptions): void {
    if (this.supervisor) return;
    this.options = options;
    this.supervisor = Effect.runFork(superviseWorker({
      label: "RadioWorker",
      stopTimeoutMs: STOP_TIMEOUT_MS,
      start: () => this.startRun(options),
      ended: () => this.changeRun(null),
    }));
  }

  async shutDown(): Promise<void> {
    if (this.supervisor) await Effect.runPromise(Fiber.interrupt(this.supervisor));
    this.supervisor = null;
    this.relay.closeAll();
  }

  announce(text: string, volume: number): void {
    this.run?.post({ type: "announcement", text, volume });
  }

  playAnswer(id: string, wav: ArrayBuffer): void {
    this.run?.post({ type: "answer", id, wav });
  }

  stopAnswer(id: string): void {
    this.run?.post({ type: "answer-stop", id });
  }

  /** The live worker's end of a new direct channel, or null while no radio worker runs. */
  openLiveChannel(): MessagePort | null {
    if (!this.run) return null;
    const { port1, port2 } = new MessageChannel();
    this.run.post({ type: "live-port", port: port1 }, [port1]);
    return port2;
  }

  /** Calls back when a channel from `openLiveChannel` stops working or a new one is available. */
  subscribeWorkerChange(listener: () => void): () => void {
    this.workerChanged.add(listener);
    return () => { this.workerChanged.delete(listener); };
  }

  private startRun(options: RadioWorkerOptions): RadioWorkerRun {
    const mainHttpPort = options.mainHttpPort ?? httpAccess.port;
    const worker = (options.createWorker ?? createRadioWorker)({ mainHttpPort, hosts: options.hosts ?? httpAccess.hosts, settings: stationSettings() });
    const run = new RadioWorkerRun(worker, options, mainHttpPort, this.relay, this.producer);
    this.changeRun(run);
    return run;
  }

  private changeRun(run: RadioWorkerRun | null): void {
    this.run = run;
    for (const listener of this.workerChanged) listener();
  }
}
