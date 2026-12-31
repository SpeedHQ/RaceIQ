import { m } from "@raceiq/client-platform/messages";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { RecordingLayoutMigration } from "../../storage/RecordingLayoutMigration";
import { useRecordingDirectoryStatus } from "../../storage/recording-storage";
import { previewRecordingDirectories } from "../../storage/recording-storage-paths";
import { RecordingDirectoryControl } from "../../settings/RecordingDirectoryControl";
import { RecordingFrequencyControl } from "../../settings/RecordingFrequencyControl";
import { StepFrame } from "../StepFrame";

const speedAt = (time: number) => 60 - 34 * Math.sin(time * 5.2) - 12 * Math.sin(time * 13);

function StoragePreview({ frequencyHz, directory }: { frequencyHz: number; directory: string }) {
  const folders = previewRecordingDirectories(directory);
  return (
    <div className="grid gap-6">
      <svg viewBox="0 0 520 120" aria-hidden="true" className="w-full fill-app-text">
        {Array.from({ length: frequencyHz }, (_, sample) => {
          const time = sample / (frequencyHz - 1);
          return <circle key={sample} cx={6 + time * 508} cy={speedAt(time)} r="1.9" />;
        })}
      </svg>
      <strong className="text-xl font-semibold tabular-nums text-app-text">{frequencyHz} Hz</strong>
      {folders && (
        <dl className="grid gap-3">
          {[{ label: m.import_ownership_mine(), path: folders.own }, { label: m.import_ownership_others(), path: folders.others }].map(({ label, path }) => (
            <div key={label} className="grid gap-x-3.5 gap-y-0.5 @min-[640px]/onboarding:grid-cols-[10rem_minmax(0,1fr)]">
              <dt className="text-app-text-secondary">{label}</dt>
              <dd className="text-app-text [overflow-wrap:anywhere]">{path}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

export function StorageStep() {
  const { displaySettings } = useSettings();
  const directory = useRecordingDirectoryStatus().data?.directory ?? "";
  return (
    <StepFrame title={m.ob_storage_title()} previewTitle={m.ob_preview_storage()} example preview={<StoragePreview frequencyHz={displaySettings.recordingFrequencyHz} directory={directory} />}>
      <RecordingFrequencyControl row />
      <div className="[&>div]:rounded-2xl [&>div]:border-0 [&>div]:bg-app-card-raised">
        <RecordingDirectoryControl inline />
      </div>
      <RecordingLayoutMigration compact />
    </StepFrame>
  );
}
