import { parentPort, workerData, type MessagePort } from "node:worker_threads";
import { RADIO_AUDIO_PACKET_MS } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import type { LiveEngineerDeliveryStatusV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { createRadioStation } from "@raceiq/live-engineer/server/radio";
import { forwardConsole } from "../live-worker/forward-console";
import { RadioClients, type RadioClient } from "./clients";
import type { MainToRadio, RadioAccessRequest, RadioProducerMessage, RadioStatusMessage, RadioToMain, RadioWorkerData } from "./protocol";
import { startRadioSocket, type RadioSocket } from "./socket";
import { RadioSpeech } from "./speech";

type StatusReceiver = (status: LiveEngineerDeliveryStatusV3) => void;
type ControlHandlers = { [Type in MainToRadio["type"]]: (message: Extract<MainToRadio, { type: Type }>) => void };

interface RelayedClient {
  client: RadioClient;
  /** Packets main has not taken yet; a blocked main thread must not collect a backlog. */
  untaken: number;
}

export async function runRadioWorker(): Promise<void> {
  const port = parentPort!;
  const data = workerData as RadioWorkerData;
  const send = (message: RadioToMain): void => port.postMessage(message);

  forwardConsole(send);

  const speech = new RadioSpeech(send);
  /** Who sent each line, so its statuses return there. */
  const receivers = new Map<string, StatusReceiver>();
  const reportedRefusals = new Set<string>();
  const relayed = new Map<number, RelayedClient>();
  let listening = false;
  const clients = new RadioClients(() => {
    station.clientsChanged();
    if (clients.listening === listening) return;
    listening = clients.listening;
    send({ type: "listening", listening });
  });
  const station = createRadioStation({
    settings: data.settings,
    synthesize: speech.synthesize,
    emitPacket: (packet) => clients.send(packet),
    hasReadyClient: () => clients.listening,
    onStatus(status) {
      const receive = receivers.get(status.deliveryId);
      if (status.status !== "started") receivers.delete(status.deliveryId);
      receive?.(status);
      const { reason } = status;
      if (!reason || reason === "superseded" || reportedRefusals.has(reason)) return;
      reportedRefusals.add(reason);
      console.warn(`[RadioWorker] Voice line not played: ${reason}. Later lines with this reason are not logged.`);
    },
    onSpeakingChange: (speaking) => send({ type: "speaking", speaking }),
    onCalloutChange: (text) => send({ type: "callout", text }),
    onAnswerEnd: (id, status) => send({ type: "answer-end", id, status }),
  });

  const produce = (message: RadioProducerMessage, receive: StatusReceiver): void => {
    if (message.type === "line") {
      receivers.set(message.line.deliveryId, receive);
      station.receiveLine(message.line);
    } else if (message.type === "beep") station.playBeep(message.pan, message.volume);
    else if (message.type === "experiment-run") station.experimentRunChanged(message.run);
    else {
      station.reset();
      receivers.clear();
    }
  };
  const produceForMain = (message: RadioProducerMessage): void => produce(message, (status) => send({ type: "status", status }));

  let livePort: MessagePort | null = null;
  const connectLiveWorker = (next: MessagePort): void => {
    livePort?.close();
    livePort = next;
    const receive: StatusReceiver = (status) => next.postMessage({ type: "status", status } satisfies RadioStatusMessage);
    next.on("message", (message: RadioProducerMessage) => produce(message, receive));
  };

  const openRelay = ({ id, client: kind }: Extract<MainToRadio, { type: "relay-open" }>): void => {
    const client = clients.connect(kind, {
      sendText: (text) => send({ type: "relay-text", id, text }),
      sendPacket(packet) {
        relay.untaken++;
        port.postMessage({ type: "relay-packet", id, packet } satisfies RadioToMain, [packet.buffer]);
      },
      unsentMs: () => relay.untaken * RADIO_AUDIO_PACKET_MS,
    });
    const relay: RelayedClient = { client, untaken: 0 };
    relayed.set(id, relay);
  };

  const accessRequests = new Map<number, (deniedStatus: number | null) => void>();
  let nextAccessId = 0;
  const authorize = (request: RadioAccessRequest): Promise<number | null> => {
    const { promise, resolve } = Promise.withResolvers<number | null>();
    const id = nextAccessId++;
    accessRequests.set(id, resolve);
    send({ type: "access", id, request });
    return promise;
  };

  let socket: RadioSocket | null = null;
  const stop = async (): Promise<void> => {
    station.dispose();
    await socket?.stop();
    livePort?.close();
    send({ type: "stopped" });
    port.close();
  };

  const handlers: ControlHandlers = {
    line: produceForMain,
    "experiment-run": produceForMain,
    beep: produceForMain,
    reset: produceForMain,
    "live-port": (message) => connectLiveWorker(message.port),
    settings: (message) => station.applySettings(message.settings),
    announcement: (message) => station.playAnnouncement(message.text, message.volume),
    answer: (message) => station.playAnswer(message.id, message.wav, message.fromMs),
    "answer-stop": (message) => station.stopAnswer(message.id),
    speech: (message) => speech.resolve(message.id, message.wav),
    "speech-failed": (message) => speech.reject(message.id, message.error),
    prewarmed: (message) => speech.addPrewarmed(message.text, message.wav),
    "prewarmed-cleared": () => speech.clearPrewarmed(),
    "access-result": (message) => {
      accessRequests.get(message.id)?.(message.deniedStatus);
      accessRequests.delete(message.id);
    },
    "relay-open": openRelay,
    "relay-ready": (message) => {
      const relay = relayed.get(message.id);
      if (relay) clients.setReady(relay.client, message.ready);
    },
    "relay-taken": (message) => {
      const relay = relayed.get(message.id);
      if (relay) relay.untaken--;
    },
    "relay-close": (message) => {
      const relay = relayed.get(message.id);
      relayed.delete(message.id);
      if (relay) clients.disconnect(relay.client);
    },
    stop: () => { void stop(); },
  };
  port.on("message", (message: MainToRadio) => (handlers[message.type] as (message: MainToRadio) => void)(message));

  try {
    socket = startRadioSocket({ hosts: data.hosts, mainHttpPort: data.mainHttpPort, clients, authorize });
  } catch (error) {
    console.error("[RadioWorker] Direct audio socket unavailable; clients use the main socket:", error);
  }
  send({ type: "ready", socketPort: socket?.port ?? null });
}
