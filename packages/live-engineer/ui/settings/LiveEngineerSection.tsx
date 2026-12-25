import { Tabs, TabsContent, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { m } from "@raceiq/client-platform/messages";
import { LiveEngineerVoiceSettings } from "./LiveEngineerVoiceSettings";
import { LiveEngineerVoicePackCard } from "./LiveEngineerVoicePackCard";
import { RadioModal } from "../radio/RadioModal";
import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";

export function LiveEngineerSection() {
  const enabled = useFeatureFlag("liveSpotterEngineer");
  if (!enabled) return null;
  return <section className="space-y-5">
    <h2 className="text-lg font-semibold text-app-text">{m.label_live_engineer()}</h2>
    <Tabs defaultValue="voice-packs" className="flex flex-col gap-5">
      <TabsList variant="underline" aria-label={m.label_live_engineer()}>
        <TabsTrigger value="voice-packs" variant="underline">{m.live_engineer_language_packs()}</TabsTrigger>
        <TabsTrigger value="language" variant="underline">{m.label_language()}</TabsTrigger>
        <TabsTrigger value="features" variant="underline">{m.live_engineer_tab_features()}</TabsTrigger>
      </TabsList>
      <TabsContent value="voice-packs" className="space-y-3">
        <p className="text-sm text-app-text-muted">{m.live_engineer_language_packs_hint()}</p>
        <LiveEngineerVoicePackCard allLanguages />
      </TabsContent>
      <TabsContent value="language"><LiveEngineerVoiceSettings /></TabsContent>
      <TabsContent value="features"><RadioModal /></TabsContent>
    </Tabs>
  </section>;
}
