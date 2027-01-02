import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import { completeChoice, FeatureModelSetting, type ModelChoice } from "./FeatureModelSetting";

function paintShopModelPatch(next: ModelChoice): Pick<DisplaySettings, "paintShopProvider" | "paintShopModel"> | null {
  const choice = completeChoice(next);
  return choice && { paintShopProvider: choice.provider, paintShopModel: choice.model };
}

export function PaintShopAiSection() {
  const { displaySettings } = useSettings();
  return <FeatureModelSetting
    title={m.paint_shop_model_title()}
    description={m.paint_shop_model_desc()}
    saveFailed={m.paint_shop_model_save_failed()}
    feature="ai-paint-shop"
    saved={{ provider: displaySettings.paintShopProvider, model: displaySettings.paintShopModel }}
    toPatch={paintShopModelPatch}
  />;
}
