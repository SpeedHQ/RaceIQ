import type { ProcessingMetadata } from "../../racing/sessions/types";

type RecordingProcessingFailure =
  | { status: 409; body: { code: "RECORDING_PROCESSING"; error: string } }
  | { status: 422; body: { code: "RECORDING_PROCESSING_FAILED"; error: string } };

export function recordingProcessingHttpError(processing: readonly ProcessingMetadata[]): RecordingProcessingFailure | undefined {
  const failed = processing.find((item) => item.state === "failed");
  if (failed) {
    return { status: 422, body: { code: "RECORDING_PROCESSING_FAILED", error: failed.error?.trim() || "Recording processing failed" } };
  }
  if (processing.some((item) => item.state === "queued" || item.state === "processing")) {
    return { status: 409, body: { code: "RECORDING_PROCESSING", error: "Recording is queued or processing" } };
  }
}
