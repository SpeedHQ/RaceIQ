import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { useLiveEngineerStore } from "@raceiq/live-engineer/ui";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import { completeChoice, FeatureModelSetting, type ModelChoice } from "./FeatureModelSetting";

export function engineerModelPatch(next: ModelChoice): Pick<DisplaySettings, "raceEngineerProvider" | "raceEngineerModel"> | null {
  const choice = completeChoice(next);
  return choice && { raceEngineerProvider: choice.provider, raceEngineerModel: choice.model };
}

/** Shown with the other AI features, where drivers look for it. */
export function EngineerAiSection() {
  return <EngineerModelSetting title={m.settings_radio_race_engineer()} feature="ai-race-engineer" />;
}

export function EngineerModelSetting({ title, feature = "race-engineer" }: { title: string; /** Starts the ids of the rows, which appear in two sections. */ feature?: string }) {
  const { displaySettings } = useSettings();
  return <FeatureModelSetting
    title={title}
    description={m.race_engineer_settings_model_desc()}
    saveFailed={m.race_engineer_settings_save_failed()}
    feature={feature}
    saved={{ provider: displaySettings.raceEngineerProvider, model: displaySettings.raceEngineerModel }}
    toPatch={engineerModelPatch}
    fastHint={m.race_engineer_fast_model_hint()}
  >
    <SlowModelWarning />
    <p className="text-app-detail text-app-text-secondary">{m.race_engineer_privacy()}</p>
  </FeatureModelSetting>;
}

function SlowModelWarning() {
  const slow = useLiveEngineerStore((state) => state.conversation?.modelSlow ?? false);
  return slow ? <p role="status" className="text-app-detail text-status-warning">{m.race_engineer_model_slow()}</p> : null;
}
