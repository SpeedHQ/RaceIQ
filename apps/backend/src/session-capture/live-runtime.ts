import { createLiveCaptureWorker } from "./live-worker-factory";
import { configureLiveCaptureWorkerFactory } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { registerLiveCaptureRecoveryReplay } from "@raceiq/backend-core/session-capture/live-recovery";
import { replayLiveCaptureTail } from "@raceiq/backend-core/session-capture/live-recovery-replay";

/** Bind host codecs before telemetry ingress or startup capture recovery begins. */
// fallow-ignore-next-line unused-export -- release-gated live capture; docs/contributing/telemetry-recordings.md keeps it out of production boot
export function configureLiveCaptureRuntime(): void {
  configureLiveCaptureWorkerFactory(createLiveCaptureWorker);
  registerLiveCaptureRecoveryReplay((captureEpoch) => replayLiveCaptureTail(captureEpoch, createLiveCaptureWorker));
}
