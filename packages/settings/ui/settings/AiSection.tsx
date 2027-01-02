import { m } from "@raceiq/client-platform/messages";
import { AiAnalysisSection } from "./AiAnalysisSection";
import { AiAutoTuneSection } from "./AiAutoTuneSection";
import { AiChatSection } from "./AiChatSection";
import { AiDriverProfileSection } from "./AiDriverProfileSection";
import { EngineerAiSection } from "./EngineerModelSetting";
import { PaintShopAiSection } from "./PaintShopModelSetting";
import { ProviderSetupSection } from "./ProviderSetupSection";
import { useAiSettings } from "./useAiSettings";

export function AiSection() {
  const { settingsLoaded, providerSetup, analysis, chat, autoTune, driverProfile } = useAiSettings();

  if (!settingsLoaded) return <p className="text-app-detail text-app-text-secondary">{m.ai_settings_loading()}</p>;
  return (
    <div className="space-y-9">
      <ProviderSetupSection state={providerSetup} />
      <AiAnalysisSection state={analysis} />
      <AiChatSection state={chat} />
      <AiAutoTuneSection state={autoTune} />
      <EngineerAiSection />
      <PaintShopAiSection />
      <AiDriverProfileSection state={driverProfile} />
    </div>
  );
}
