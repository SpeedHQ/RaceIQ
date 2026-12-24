import { useSettingsHost } from "../../host";
import { RecordingIllustration } from "./RecordingIllustration";

export function RecordingStep() {
  const { m } = useSettingsHost();
  return (
    <div className="flex flex-col items-center justify-center py-6 text-center">
      <RecordingIllustration />
      <h2 className="mb-2 text-2xl font-bold tracking-tight text-app-text">{m.ob_recording_title()}</h2>
      <p className="mt-2 max-w-md text-sm leading-relaxed text-app-text-muted">{m.ob_community_recording()}</p>
      <p className="mt-3 max-w-md text-sm leading-relaxed text-app-text-muted">{m.ob_recording_motec()}</p>
    </div>
  );
}
