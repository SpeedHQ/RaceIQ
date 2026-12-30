import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { m } from "@raceiq/client-platform/messages";
import { SettingGroup } from "@raceiq/client-ui/setting-row";
import { type ReactNode, useEffect, useRef } from "react";
import { RadioAudioSettings, RadioGameSettings } from "../radio/RadioSettings";
import { useLiveEngineerStore } from "../store";
import { EngineerQuestionSettings } from "./EngineerQuestionSettings";
import { LiveEngineerVoicePackCard } from "./LiveEngineerVoicePackCard";
import { LiveEngineerVoiceSettings } from "./LiveEngineerVoiceSettings";

export function LiveEngineerSection({ modelSetting }: { modelSetting: ReactNode }) {
  const enabled = useFeatureFlag("liveSpotterEngineer");
  const questionsRef = useRef<HTMLDivElement>(null);
  // A question that failed for lack of a provider brought the driver here to choose one.
  useEffect(() => {
    if (useLiveEngineerStore.getState().conversation?.error === "missing-provider") questionsRef.current?.focus();
  }, []);
  if (!enabled) return null;
  return <div className="space-y-9">
    <RadioGameSettings />
    <LiveEngineerVoiceSettings />
    <SettingGroup title={m.label_sound()}><RadioAudioSettings /></SettingGroup>
    <div ref={questionsRef} tabIndex={-1} className="scroll-mt-4 outline-none"><EngineerQuestionSettings modelSetting={modelSetting} /></div>
    <SettingGroup id="voice-packs" title={m.live_engineer_language_packs()} description={m.live_engineer_language_packs_hint()}>
      <LiveEngineerVoicePackCard allLanguages />
    </SettingGroup>
  </div>;
}
