import { m } from "@raceiq/client-platform/messages";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { Switch } from "@raceiq/client-ui/switch";

/** Only the desktop app has a window to close. */
export function KeepRunningSetting() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  if (displaySettings.keepRunningWhenClosed === undefined) return null;
  return (
    <SettingRow id="keep-running-when-closed" htmlFor="keep-running-when-closed" label={m.settings_keep_running_when_closed()} help={m.settings_keep_running_when_closed_desc()}>
      <Switch
        id="keep-running-when-closed"
        checked={displaySettings.keepRunningWhenClosed}
        onCheckedChange={(checked) => saveSettings.mutate({ keepRunningWhenClosed: checked })}
      />
    </SettingRow>
  );
}
