import { m } from "@raceiq/client-platform/messages";
import type { LoadedSettings } from "./use-setup-settings";

/** What to say while settings are not there to be shown. */
export function SettingsStatus({ settings }: { settings: LoadedSettings }) {
  if (settings.state === "loading") return <p role="status" className="text-app-text-muted">{m.browser_loading_setup()}</p>;
  if (settings.state === "ready") return settings.groups.length === 0 ? <p className="text-app-text-muted">{m.setup_no_settings()}</p> : null;
  return (
    <p role="alert" className="text-app-text-secondary [overflow-wrap:anywhere]">
      {m.setup_settings_load_error()} {settings.message}{" "}
      <button type="button" className="cursor-pointer underline focus-visible:outline-2 focus-visible:outline-app-accent" onClick={settings.retry}>{m.label_retry()}</button>
    </p>
  );
}

/** The name of a setting, which opens its guide entry when there is one. */
export function SettingName({ label, helpId, onExplain }: { label: string; helpId?: string; onExplain?: (helpId: string) => void }) {
  if (!helpId || !onExplain) return label;
  return (
    <button
      type="button"
      title={m.lmu_setup_parameter_explanation()}
      onClick={() => onExplain(helpId)}
      className="cursor-pointer text-left underline decoration-app-border-hover decoration-dotted underline-offset-4 hover:text-app-text focus-visible:outline-2 focus-visible:outline-app-accent"
    >
      {label}
    </button>
  );
}
