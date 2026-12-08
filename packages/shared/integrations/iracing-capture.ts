export interface IRacingCaptureStatus {
  supported: boolean;
  connected: boolean;
  state: "unavailable" | "disconnected" | "waiting-for-iracing" | "waiting-for-recording" | "recording" | "saving" | "error";
  reason: "unsupported-platform" | "feature-disabled" | "documents-unavailable" | "sdk-command-failed" | "archive-failed" | null;
  sourceDirectory: string | null;
  archiveDirectory: string;
  savedFiles: number;
  lastSavedFile: string | null;
}
