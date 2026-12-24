import { VOICE_CHAT_MAX_KEY_TERMS, VOICE_CHAT_SAMPLE_RATE, type VoiceChatErrorCode, type VoiceChatServerMessage } from "@raceiq/shared/platform/voice-chat/protocol";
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
  z.object({ type: z.literal("start"), mode: z.enum(["auto", "push-to-talk"]), keyTerms: z.array(z.string().max(100)).max(VOICE_CHAT_MAX_KEY_TERMS) }),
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

interface Connection {
  session: RecognitionSession;
  startTimeout: Fiber.Fiber<void>;
  started: boolean;
  readyAt?: number;
  audioBytes: number;
}

export function createListenSocketHandlers(recognizer: Recognizer, models: SpeechModelService, now: () => number = () => performance.now()): ListenSocketHandlers {
  const connections = new WeakMap<ListenSocket, Connection>();

  const send = (socket: ListenSocket, message: VoiceChatServerMessage) => socket.send(JSON.stringify(message));

  function release(socket: ListenSocket) {
    const connection = connections.get(socket);
    if (!connection) return;
    connections.delete(socket);
    Effect.runFork(Fiber.interrupt(connection.startTimeout));
    connection.session.close();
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
    connection.session.audio(audio);
  }

  return {
    open(socket) {
      const session = recognizer.open((message) => {
        if (message.type === "error") return fail(socket, message.code);
        const connection = connections.get(socket);
        if (message.type === "ready" && connection) connection.readyAt = now();
        send(socket, message);
      });
      if (!session) {
        send(socket, { type: "error", code: "busy" });
        socket.close();
        return;
      }
      const startTimeout = Effect.runFork(
        Effect.sleep(START_TIMEOUT_MS).pipe(Effect.andThen(Effect.sync(() => reject(socket, "start-timeout")))),
      );
      connections.set(socket, { session, startTimeout, started: false, audioBytes: 0 });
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
      if (parsed.data.type === "end") return connection.session.end();
      connection.started = true;
      Effect.runFork(Fiber.interrupt(connection.startTimeout));
      const model = models.installed();
      if (!model) return fail(socket, "model-missing");
      connection.session.start({ model, mode: parsed.data.mode, keyTerms: parsed.data.keyTerms });
    },
    close: release,
  };
}
