import { m } from "@raceiq/client-platform/messages";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { KeepRunningSetting } from "../../settings/general/KeepRunningSetting";
import { LaunchOnLoginControl } from "../../settings/general/LaunchOnLoginControl";
import { PreviewText } from "../PreviewText";
import { StepFrame } from "../StepFrame";

function TaskbarPreview({ running }: { running: boolean }) {
  return (
    <div className="grid gap-12">
      {running
        ? <PreviewText title={m.ob_preview_running()} detail={m.ob_preview_running_desc()} />
        : <PreviewText title={m.ob_preview_closed()} detail={m.ob_preview_closed_desc()} />}
      <div aria-hidden="true" className="flex h-13 items-center justify-end gap-4 rounded-xl bg-app-card-raised px-4.5 text-app-subtext text-app-text-secondary">
        {running && <img src="/favicon.png" alt="" className="size-6.5 object-contain" />}
        <span>18:42</span>
      </div>
    </div>
  );
}

export function StartupStep() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const supported = displaySettings.launchOnLoginSupported ?? !!displaySettings.isCompiled;
  return (
    <StepFrame
      title={m.ob_startup_title()}
      help={m.ob_startup_desc()}
      previewTitle={m.ob_preview_startup()}
      preview={<TaskbarPreview running={!!displaySettings.launchOnLogin} />}
    >
      <SettingRow id="launch-on-login" htmlFor="launch-on-login" label={m.label_launch_on_login()}>
        <LaunchOnLoginControl
          id="launch-on-login"
          supported={supported}
          checked={!!displaySettings.launchOnLogin}
          onChange={(checked) => saveSettings.mutate({ launchOnLogin: checked })}
        />
      </SettingRow>
      <KeepRunningSetting />
    </StepFrame>
  );
}
