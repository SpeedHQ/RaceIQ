import { VAD_ASSET } from "./models";
import type { RecognitionCommand, RecognitionEvent } from "./recognition-protocol";
import { createSherpaEngine } from "./sherpa-engine";
import { assertLoadable } from "./speech-files";
import type { LoadedSpeechModel, SpeechEngine } from "./speech-engine";
import { createUtteranceSession, type UtteranceSession } from "./utterance-session";

declare const self: Worker;

const engine: SpeechEngine = createSherpaEngine();
let loaded: { directory: string; model: LoadedSpeechModel } | undefined;
let current: { id: number; session: UtteranceSession } | undefined;

const post = (event: RecognitionEvent) => self.postMessage(event);

function start(command: Extract<RecognitionCommand, { type: "start" }>) {
  if (loaded?.directory !== command.model.directory) {
    assertLoadable(command.model, VAD_ASSET.sha256);
    loaded = { directory: command.model.directory, model: engine.load(command.model) };
  }
  const session = createUtteranceSession({
    mode: command.mode,
    detector: loaded.model.createDetector(),
    decode: loaded.model.createDecoder(command.keyTerms),
    emit: (message) => post({ type: "message", id: command.id, message }),
  });
  current = { id: command.id, session };
  post({ type: "message", id: command.id, message: { type: "ready" } });
}

function forward(session: UtteranceSession, command: Extract<RecognitionCommand, { type: "audio" | "end" | "stop" }>) {
  if (command.type === "audio") session.audio(command.pcm);
  else if (command.type === "end") session.end();
  else {
    session.close();
    current = undefined;
  }
}

function recover(command: RecognitionCommand, error: unknown) {
  console.error("[VoiceChat] recognition failed:", error);
  current?.session.close();
  current = undefined;
  if (command.type === "start") {
    loaded = undefined;
    Bun.gc(true);
  }
  post({ type: "failed", id: "id" in command ? command.id : 0, detail: error instanceof Error ? error.message : String(error) });
}

self.onmessage = ({ data }: MessageEvent<RecognitionCommand>) => {
  try {
    if (data.type === "check") {
      post({ type: "checked", version: engine.version(data.runtime) });
    } else if (data.type === "unload") {
      current = undefined;
      loaded = undefined;
      // Terminating the worker leaks the native model; only collecting it here frees the memory.
      Bun.gc(true);
    } else if (data.type === "start") {
      current?.session.close();
      start(data);
    } else if (current?.id === data.id) {
      forward(current.session, data);
    }
  } catch (error) {
    recover(data, error);
  }
};
