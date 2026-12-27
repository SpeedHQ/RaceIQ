import { m } from "@raceiq/client-platform/messages";
import { RecordingLayoutMigration } from "../../storage/RecordingLayoutMigration";
import { RecordingDirectoryControl } from "../../settings/RecordingDirectoryControl";
import { RecordingFrequencyControl } from "../../settings/RecordingFrequencyControl";

export function StorageStep() {
  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold text-app-text">{m.label_storage()}</h2>
      <RecordingFrequencyControl />
      <RecordingDirectoryControl inline />
      <RecordingLayoutMigration compact />
    </div>
  );
}
