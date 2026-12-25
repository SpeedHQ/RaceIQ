import { IS_COMPILED } from "@raceiq/shared/platform/runtime/data-paths";
import type { VoiceChatServerMessage } from "@raceiq/shared/platform/voice-chat/protocol";
import { Effect, Fiber } from "effect";
import type { RecognitionCommand, RecognitionEvent } from "./recognition-protocol";

const IDLE_UNLOAD_MS = 5 * 60_000;

export interface RecognitionWorker {
  postMessage(command: RecognitionCommand): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<RecognitionEvent>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export interface RecognitionSession {
  start(options: Omit<Extract<RecognitionCommand, { type: "start" }>, "type" | "id">): void;
  audio(pcm: Uint8Array): void;
  end(): void;
  close(): void;
}

export interface Recognizer {
  /** Null while another session holds the single slot. */
  open(emit: (message: VoiceChatServerMessage) => void): RecognitionSession | null;
  dispose(): void;
}

export function spawnRecognitionWorker(): RecognitionWorker {
  return new Worker(IS_COMPILED ? "./packages/voice-chat/server/recognition-worker.ts" : new URL("./recognition-worker.ts", import.meta.url));
}

interface RecognizerOptions {
  spawn?: () => RecognitionWorker;
  idleUnloadMs?: number;
  /** Runs before a session hears that the engine failed, so the status it then reads is current. */
  onFailure?: () => Promise<void>;
}

export function createRecognizer({ spawn = spawnRecognitionWorker, idleUnloadMs = IDLE_UNLOAD_MS, onFailure = async () => {} }: RecognizerOptions = {}): Recognizer {
  let worker: RecognitionWorker | null = null;
  let active: { id: number; emit: (message: VoiceChatServerMessage) => void } | null = null;
  let idle: Fiber.Fiber<void> | null = null;
  let nextId = 0;

  function cancelIdle() {
    if (idle) Effect.runFork(Fiber.interrupt(idle));
    idle = null;
  }

  function stopWorker() {
    worker?.terminate();
    worker = null;
  }

  function report(detail: string) {
    console.error("[VoiceChat] recognition engine failed:", detail);
    const failed = active;
    Effect.runFork(
      Effect.tryPromise(onFailure).pipe(
        Effect.catch((error) => Effect.sync(() => console.error("[VoiceChat] speech file check failed:", error))),
        Effect.andThen(Effect.sync(() => {
          if (failed && active === failed) failed.emit({ type: "error", code: "engine-failed" });
        })),
      ),
    );
  }

  function crash(detail: string) {
    stopWorker();
    report(detail);
  }

  function ensureWorker(): RecognitionWorker {
    if (worker) return worker;
    const spawned = spawn();
    spawned.onmessage = ({ data }) => {
      if (spawned !== worker || data.type === "checked") return;
      // The worker stays: terminating it would leak whatever the native engine had allocated.
      if (data.type === "failed") report(data.detail);
      else if (data.id === active?.id) active.emit(data.message);
    };
    spawned.onerror = (event) => {
      event.preventDefault();
      if (spawned === worker) crash(event.message);
    };
    worker = spawned;
    return spawned;
  }

  return {
    open(emit) {
      if (active) return null;
      cancelIdle();
      const session = { id: ++nextId, emit };
      active = session;
      let started = false;
      const post = (command: RecognitionCommand) => {
        if (started && active === session) worker?.postMessage(command);
      };
      return {
        start(options) {
          if (started || active !== session) return;
          started = true;
          try {
            ensureWorker().postMessage({ type: "start", id: session.id, ...options });
          } catch (error) {
            crash(error instanceof Error ? error.message : String(error));
          }
        },
        audio: (pcm) => post({ type: "audio", id: session.id, pcm }),
        end: () => post({ type: "end", id: session.id }),
        close() {
          if (active !== session) return;
          post({ type: "stop", id: session.id });
          active = null;
          if (worker) idle = Effect.runFork(Effect.sleep(idleUnloadMs).pipe(Effect.andThen(Effect.sync(() => worker?.postMessage({ type: "unload" })))));
        },
      };
    },
    dispose() {
      cancelIdle();
      active = null;
      stopWorker();
    },
  };
}
