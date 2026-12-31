import { m } from "@raceiq/client-platform/messages";
import { LiveEngineerPackageStep, LiveEngineerRadioPreview } from "@raceiq/live-engineer/ui";
import { StepFrame } from "../StepFrame";

export function RaceEngineerStep() {
  return (
    <StepFrame title={m.label_live_engineer()} help={m.ob_engineer_desc()} previewTitle={m.ob_preview_radio()} example preview={<LiveEngineerRadioPreview />}>
      <LiveEngineerPackageStep />
    </StepFrame>
  );
}
