import { RecordingLayoutMigration } from "../../bindings";
import { useSettingsHost } from "../../host";
import { RecordingDirectoryControl } from "../../settings/RecordingDirectoryControl";
import { RecordingFrequencyControl } from "../../settings/RecordingFrequencyControl";

export function StorageStep() {
  const { m } = useSettingsHost();
  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold text-app-text">{m.label_storage()}</h2>
      <RecordingFrequencyControl />
      <RecordingDirectoryControl inline />
      <RecordingLayoutMigration compact />
    </div>
  );
}
