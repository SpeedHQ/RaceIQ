import { Effect } from "effect";
import { OnlineAdapterError } from "./adapter-error";
import { APP_VERSION } from "@raceiq/shared/platform/runtime/app-version";
import type { LapSetup } from "./payload";
import { signUpload } from "./upload-signature";
import type { WorkerApi, WorkerUpload, WorkerUploadRequest } from "./worker-api";

export interface SendLapInput extends Omit<WorkerUploadRequest, "bytes" | "sha256" | "setup" | "appVersion"> {
  recording: Uint8Array<ArrayBuffer>;
  setup: LapSetup | null;
  /** Checked before every step, so a lap that was deleted, beaten or stopped being shared is not sent. */
  isCurrent(): Promise<boolean>;
}
export type SendLapResult =
  | { status: "sent"; upload: WorkerUpload }
  | { status: "not_ranked"; timeToBeatMs: number | null };

const sha256 = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

export const sendLap = (api: WorkerApi, token: string, { recording, setup, isCurrent, ...lap }: SendLapInput, accountId: string) => Effect.gen(function* () {
  const stillWanted = Effect.tryPromise({ try: isCurrent, catch: () => new OnlineAdapterError("service_unavailable", true) }).pipe(
    Effect.flatMap((current) => current ? Effect.void : Effect.fail(new OnlineAdapterError("activity_revision_conflict", false))));
  yield* stillWanted;
  const upload: WorkerUploadRequest = {
    ...lap, bytes: recording.byteLength, sha256: sha256(recording), appVersion: APP_VERSION,
    ...(setup ? { setup: { content: Buffer.from(setup.content).toString("base64"), sha256: setup.sha256 } } : {}),
  };
  const signature = signUpload(accountId, upload);
  const answer = yield* api.requestUpload(token, { ...upload, ...(signature ? { signature } : {}) });
  if (answer.status === "not_ranked") return answer satisfies SendLapResult;
  if (!("uploadUrl" in answer)) return { status: "sent", upload: answer } satisfies SendLapResult;
  yield* stillWanted;
  yield* api.sendFile(answer, recording);
  yield* stillWanted;
  return { status: "sent", upload: yield* api.completeUpload(token, answer.id) } satisfies SendLapResult;
});
