import { Tabs, TabsContent, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { m } from "@raceiq/client-platform/messages";
import { LiveEngineerVoiceSettings } from "./LiveEngineerVoiceSettings";
import { LiveEngineerVoicePackCard } from "./LiveEngineerVoicePackCard";
import { RadioModal } from "../radio/RadioModal";
import { type ReactNode, useState } from "react";
import { useLiveEngineerStore } from "../store";
import { EngineerQuestionSettings } from "./EngineerQuestionSettings";
import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";

export function LiveEngineerSection({ modelSetting }: { modelSetting: ReactNode }) {
  const enabled = useFeatureFlag("liveSpotterEngineer");
  // A question that failed for lack of a provider brought the driver here to choose one.
  const [initialTab] = useState(() => (useLiveEngineerStore.getState().conversation?.error === "missing-provider" ? "questions" : "voice-packs"));
  if (!enabled) return null;
  return <section className="space-y-5">
    <h2 className="text-lg font-semibold text-app-text">{m.label_live_engineer()}</h2>
    <Tabs defaultValue={initialTab} className="flex flex-col gap-5">
      <TabsList variant="underline" aria-label={m.label_live_engineer()}>
        <TabsTrigger value="voice-packs" variant="underline">{m.live_engineer_language_packs()}</TabsTrigger>
        <TabsTrigger value="language" variant="underline">{m.label_language()}</TabsTrigger>
        <TabsTrigger value="features" variant="underline">{m.live_engineer_tab_features()}</TabsTrigger>
        <TabsTrigger value="questions" variant="underline">{m.race_engineer_tab_questions()}</TabsTrigger>
      </TabsList>
      <TabsContent value="voice-packs" className="space-y-3">
        <p className="text-sm text-app-text-muted">{m.live_engineer_language_packs_hint()}</p>
        <LiveEngineerVoicePackCard allLanguages />
      </TabsContent>
      <TabsContent value="language"><LiveEngineerVoiceSettings /></TabsContent>
      <TabsContent value="features"><RadioModal /></TabsContent>
      <TabsContent value="questions"><EngineerQuestionSettings modelSetting={modelSetting} /></TabsContent>
    </Tabs>
  </section>;
}
