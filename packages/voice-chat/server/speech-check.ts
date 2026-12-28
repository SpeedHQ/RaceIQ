import { Effect } from "effect";
import { createSpeechModelService } from "./model-installer";
import { defaultSpeechModelRoot } from "./models";
import type { RecognitionEvent } from "./recognition-protocol";
import { spawnRecognitionWorker } from "./recognizer";

const CHECK_TIMEOUT_MS = 60_000;

/** Installs the speech runtime if absent, loads it in the recognition worker and returns its version. */
export async function checkSpeechRuntime(): Promise<string> {
  const runtime = await createSpeechModelService({ root: defaultSpeechModelRoot(), language: () => "en" }).installRuntime();
  return Effect.runPromise(
    Effect.acquireUseRelease(
      Effect.sync(spawnRecognitionWorker),
      (worker) =>
        Effect.callback<string, Error>((resume) => {
          worker.onmessage = ({ data }: MessageEvent<RecognitionEvent>) => {
            if (data.type === "checked") resume(Effect.succeed(data.version));
            else if (data.type === "failed") resume(Effect.fail(new Error(data.detail)));
          };
          worker.onerror = (event) => {
            event.preventDefault();
            resume(Effect.fail(new Error(event.message)));
          };
          worker.postMessage({ type: "check", runtime });
        }).pipe(Effect.timeout(CHECK_TIMEOUT_MS)),
      (worker) => Effect.sync(() => worker.terminate()),
    ),
  );
}
