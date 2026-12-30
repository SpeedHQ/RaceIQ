import { m } from "@raceiq/client-platform/messages";
import { applyLocale } from "@raceiq/client-platform/format/locale";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { Switch } from "@raceiq/client-ui/switch";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { LOCALES } from "@raceiq/shared/platform/i18n/locales";
import { useState } from "react";
import { LaunchOnLoginControl } from "./LaunchOnLoginControl";

export function GeneralSection() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const [languageError, setLanguageError] = useState("");
  const desktopOwned = displaySettings.launchOnLoginOwner === "desktop";
  const startupSupported = displaySettings.launchOnLoginSupported ?? !!displaySettings.isCompiled;

  return (
    <div className="space-y-6">
      <p className="text-app-detail text-app-text-secondary">{m.settings_general_desc()}</p>
      <div className="space-y-2">
        <SettingRow id="language" htmlFor="settings-language" label={m.label_language()} help={m.settings_language_desc()}>
          <div className="w-65 max-w-full">
            <SearchSelect
              id="settings-language"
              value={displaySettings.language ?? "en"}
              onChange={async (code) => {
                setLanguageError("");
                try {
                  await saveSettings.mutateAsync({ language: code });
                  applyLocale(code);
                } catch (err) {
                  setLanguageError(err instanceof Error ? err.message : m.label_failed_to_save());
                }
              }}
              options={LOCALES.map((loc) => ({ value: loc.code, label: `${loc.label} (${loc.code})` }))}
              placeholder={m.settings_language_search_placeholder()}
            />
          </div>
        </SettingRow>
        {languageError && <p className="text-app-detail text-status-danger" role="alert">{languageError}</p>}
      </div>
      <SettingRow
        id="launch-on-login"
        htmlFor={desktopOwned ? undefined : "launch-on-login"}
        label={m.label_launch_on_login()}
        help={desktopOwned ? undefined : m.settings_launch_on_login_desc()}
        stacked={desktopOwned}
      >
        <LaunchOnLoginControl
          id="launch-on-login"
          desktopOwned={desktopOwned}
          supported={startupSupported}
          checked={!!displaySettings.launchOnLogin}
          onChange={(checked) => saveSettings.mutate({ launchOnLogin: checked })}
        />
      </SettingRow>
      {displaySettings.keepRunningWhenClosed !== undefined && (
        <SettingRow id="keep-running-when-closed" htmlFor="keep-running-when-closed" label={m.settings_keep_running_when_closed()} help={m.settings_keep_running_when_closed_desc()}>
          <Switch
            id="keep-running-when-closed"
            checked={displaySettings.keepRunningWhenClosed}
            onCheckedChange={(checked) => saveSettings.mutate({ keepRunningWhenClosed: checked })}
          />
        </SettingRow>
      )}
    </div>
  );
}
