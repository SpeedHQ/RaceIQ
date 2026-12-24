import { Label, SearchSelect, Switch, useSaveSettings, useSettings } from "../../bindings";
import { useSettingsHost } from "../../host";
import { LOCALES } from "@raceiq/shared/platform/i18n/locales";
import { useState } from "react";
import { LaunchOnLoginControl } from "./LaunchOnLoginControl";
import { OnlineSection } from "@raceiq/online/ui"
export function GeneralSection() {
  const { m, applyLocale } = useSettingsHost();
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const [languageError, setLanguageError] = useState("");
  const desktopOwned = displaySettings.launchOnLoginOwner === "desktop";
  const startupSupported = displaySettings.launchOnLoginSupported ?? !!displaySettings.isCompiled;

  return (
    <section>
      <h2 className="text-lg font-semibold text-app-text mb-1">{m.label_general()}</h2>
      <p className="text-sm text-app-text-muted mb-4">{m.settings_general_desc()}</p>
      <div className="max-w-xs mb-6">
        <Label htmlFor="settings-language" className="text-app-text-secondary">
          {m.label_language()}
        </Label>
        <div className="mt-1.5">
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
        <p className="text-app-text-muted text-xs mt-1">{m.settings_language_desc()}</p>
        {languageError && (
          <p className="text-status-danger text-xs mt-1" role="alert">
            {languageError}
          </p>
        )}
      </div>
      <div className="max-w-xs">
        <Label htmlFor={desktopOwned ? undefined : "launch-on-login"} className={startupSupported && !desktopOwned ? "text-app-text-secondary" : "text-app-text-muted"}>
          {m.label_launch_on_login()}
        </Label>
        <div className="mt-1.5">
          <LaunchOnLoginControl
            id="launch-on-login"
            desktopOwned={desktopOwned}
            supported={startupSupported}
            checked={!!displaySettings.launchOnLogin}
            onChange={(checked) => saveSettings.mutate({ launchOnLogin: checked })}
          />
        </div>
        {!desktopOwned && <p className="text-app-text-muted text-xs mt-1">{m.settings_launch_on_login_desc()}</p>}
      </div>
      {displaySettings.keepRunningWhenClosed !== undefined && (
        <div className="max-w-xs mt-6">
          <Label htmlFor="keep-running-when-closed" className="text-app-text-secondary">
            {m.settings_keep_running_when_closed()}
          </Label>
          <div className="mt-1.5">
            <Switch
              id="keep-running-when-closed"
              checked={displaySettings.keepRunningWhenClosed}
              onCheckedChange={(checked) => saveSettings.mutate({ keepRunningWhenClosed: checked })}
            />
          </div>
          <p className="text-app-text-muted text-xs mt-1">{m.settings_keep_running_when_closed_desc()}</p>
        </div>
      )}
      <div className="mt-8 border-t border-app-border pt-6">
        <OnlineSection />
      </div>
    </section>
  );
}
