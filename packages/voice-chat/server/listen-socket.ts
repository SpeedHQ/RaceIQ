import { AsyncLocalStorage } from "node:async_hooks";
import { VOICE_CHAT_MAX_KEY_TERMS, VOICE_CHAT_SAMPLE_RATE, type VoiceChatErrorCode, type VoiceChatMode, type VoiceChatServerMessage } from "@raceiq/shared/platform/voice-chat/protocol";
import { Effect, Fiber } from "effect";
import { z } from "zod";
import type { SpeechModelService } from "./model-installer";
import type { RecognitionSession, Recognizer } from "./recognizer";

const START_TIMEOUT_MS = 10_000;
const MAX_AUDIO_FRAME_BYTES = 1024 * 1024;
const POLICY_VIOLATION = 1008;
const AUDIO_BYTES_PER_SECOND = VOICE_CHAT_SAMPLE_RATE * 2;
// Live capture can catch up in bursts after a stall, but never sustains much more than real time.
const MAX_AUDIO_SPEEDUP = 4;
const AUDIO_BURST_SECONDS = 10;

const clientMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("start"), mode: z.enum(["auto", "push-to-talk"]), keyTerms: z.array(z.string().max(100)).max(VOICE_CHAT_MAX_KEY_TERMS), purpose: z.literal("race-engineer").optional() }),
  z.object({ type: z.literal("end") }),
]);

export interface ListenSocket {
  send(data: string): unknown;
  close(code?: number, reason?: string): void;
}

export interface ListenSocketHandlers {
  open(socket: ListenSocket): void;
  message(socket: ListenSocket, message: string | Uint8Array): void;
  close(socket: ListenSocket): void;
}

export interface HeardSpeech {
  text: string;
  /** How long ago the driver started speaking. */
  startedAgoMs: number;
  mode: VoiceChatMode;
}

/** What the app does with a socket whose purpose is the Race Engineer. */
export interface RaceEngineerListening {
  heard(speech: HeardSpeech): void;
  subscribeTalkKey(listener: (held: boolean) => void): () => void;
  listening(active: boolean): void;
  /** The talk key counts as the wake phrase when hands-free speech needs one. */
  wake(): void;
}

interface Connection {
  /** Set by the start message. */
  session?: RecognitionSession;
  startTimeout: Fiber.Fiber<void>;
  started: boolean;
  readyAt?: number;
  audioBytes: number;
  /** Restores the context the socket was opened in, which recognition results lose. */
  inContext: <Result>(run: () => Result) => Result;
  speechStartedAt: Map<number, number>;
  raceEngineer?: { mode: VoiceChatMode; stop: () => void };
}

export function createListenSocketHandlers(recognizer: Recognizer, models: SpeechModelService, now: () => number = () => performance.now(), raceEngineer?: RaceEngineerListening): ListenSocketHandlers {
  const connections = new WeakMap<ListenSocket, Connection>();
  /** The socket that holds the recognizer's single session. */
  let active: ListenSocket | null = null;

  const isEngineerListening = () => active !== null && connections.get(active)?.raceEngineer !== undefined;

  const send = (socket: ListenSocket, message: VoiceChatServerMessage) => socket.send(JSON.stringify(message));

  function release(socket: ListenSocket) {
    const connection = connections.get(socket);
    if (!connection) return;
    connections.delete(socket);
    if (active === socket) active = null;
    Effect.runFork(Fiber.interrupt(connection.startTimeout));
    connection.raceEngineer?.stop();
    connection.session?.close();
  }

  function startRaceEngineer(socket: ListenSocket, connection: Connection, engineer: RaceEngineerListening, mode: VoiceChatMode) {
    const unsubscribe = engineer.subscribeTalkKey((held) => {
      send(socket, { type: "talk", held });
      if (held && mode === "auto") engineer.wake();
    });
    engineer.listening(true);
    connection.raceEngineer = {
      mode,
      stop: () => {
        unsubscribe();
        engineer.listening(false);
      },
    };
  }

  function deliverSpeech(connection: Connection, message: VoiceChatServerMessage) {
    if (!connection.raceEngineer) return;
    const { mode } = connection.raceEngineer;
    if (message.type === "speech-start") connection.speechStartedAt.set(message.utterance, now());
    if (message.type !== "final") return;
    const startedAt = connection.speechStartedAt.get(message.utterance) ?? now();
    connection.speechStartedAt.delete(message.utterance);
    connection.inContext(() => raceEngineer?.heard({ text: message.text, startedAgoMs: now() - startedAt, mode }));
  }

  function fail(socket: ListenSocket, code: VoiceChatErrorCode) {
    send(socket, { type: "error", code });
    release(socket);
    socket.close();
  }

  function reject(socket: ListenSocket, reason: string) {
    release(socket);
    socket.close(POLICY_VIOLATION, reason);
  }

  function receiveAudio(socket: ListenSocket, connection: Connection, audio: Uint8Array) {
    if (connection.readyAt === undefined || audio.byteLength > MAX_AUDIO_FRAME_BYTES) return reject(socket, "invalid-audio");
    connection.audioBytes += audio.byteLength;
    const allowedSeconds = (MAX_AUDIO_SPEEDUP * (now() - connection.readyAt)) / 1000 + AUDIO_BURST_SECONDS;
    if (connection.audioBytes > allowedSeconds * AUDIO_BYTES_PER_SECOND) return reject(socket, "audio-overrun");
    connection.session?.audio(audio);
  }

  function openSession(socket: ListenSocket, connection: Connection): RecognitionSession | null {
    const session = recognizer.open((message) => {
      if (message.type === "error") return fail(socket, message.code);
      if (message.type === "ready") connection.readyAt = now();
      deliverSpeech(connection, message);
      send(socket, message);
    });
    if (!session) return null;
    connection.session = session;
    active = socket;
    return session;
  }

  return {
    open(socket) {
      if (active && !isEngineerListening()) {
        send(socket, { type: "error", code: "busy" });
        socket.close();
        return;
      }
      const startTimeout = Effect.runFork(
        Effect.sleep(START_TIMEOUT_MS).pipe(Effect.andThen(Effect.sync(() => reject(socket, "start-timeout")))),
      );
      connections.set(socket, { startTimeout, started: false, audioBytes: 0, inContext: AsyncLocalStorage.snapshot(), speechStartedAt: new Map() });
    },
    message(socket, message) {
      const connection = connections.get(socket);
      if (!connection) return;
      if (typeof message !== "string") {
        receiveAudio(socket, connection, message);
        return;
      }
      let json: unknown;
      try { json = JSON.parse(message); } catch { json = null; }
      const parsed = clientMessage.safeParse(json);
      if (!parsed.success || (parsed.data.type === "start") === connection.started) return reject(socket, "invalid-message");
      if (parsed.data.type === "end") return connection.session?.end();
      connection.started = true;
      Effect.runFork(Fiber.interrupt(connection.startTimeout));
      const model = models.installed();
      if (!model) return fail(socket, "model-missing");
      // The Race Engineer listens by itself, so speech the driver started elsewhere goes first; its client tries again later.
      if (!parsed.data.purpose && active && isEngineerListening()) fail(active, "busy");
      const session = openSession(socket, connection);
      if (!session) return fail(socket, "busy");
      if (parsed.data.purpose && raceEngineer) startRaceEngineer(socket, connection, raceEngineer, parsed.data.mode);
      session.start({ model, mode: parsed.data.mode, keyTerms: parsed.data.keyTerms });
    },
    close: release,
  };
}
