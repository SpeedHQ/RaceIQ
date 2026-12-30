import { m } from "@raceiq/client-platform/messages";
import { StepFrame } from "../StepFrame";
import { RecordingIllustration } from "./RecordingIllustration";

export function RecordingStep() {
  return (
    <StepFrame title={m.ob_recording_title()} help={m.ob_community_recording()} previewTitle={m.ob_preview_recording()} preview={<RecordingIllustration />}>
      <p className="text-app-subtext leading-relaxed text-app-text-secondary">{m.ob_recording_motec()}</p>
    </StepFrame>
  );
}
