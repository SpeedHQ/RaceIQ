import type { LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { renderGreeting, renderRadioCheck } from "@raceiq/live-engineer-core/live-engineer-renderer";
import { resolveCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { useEffect, useRef } from "react";
import { useSettings } from "../bindings";
import { useLiveEngineerHost } from "../host";
import { LiveTtsAudioPlayer } from "../audio/live-tts-player";
import { LiveTtsPlaybackSession } from "../audio/live-tts-session";
import { useLiveEngineerStore } from "../store";

function isRadioFamilyEnabled(
  family: LiveEngineerVoiceLineMessageV3["family"] | undefined,
  settings: { radioSpotterEnabled: boolean; radioRaceEngineerEnabled: boolean },
): boolean {
  if (family === undefined) return false;
  return family === "spotter" ? settings.radioSpotterEnabled : settings.radioRaceEngineerEnabled;
}

export function RadioPlaybackController() {
  const { displaySettings } = useSettings();
  const { tts } = useLiveEngineerHost();
  const sessionRef = useRef<LiveTtsPlaybackSession | null>(null);
  const line = useLiveEngineerStore((state) => state.voiceCurrent);
  const queuedNext = useLiveEngineerStore((state) => state.voiceQueue.length > 0);
  const testLineRequest = useLiveEngineerStore((state) => state.testLineRequest);
  const greetingRequest = useLiveEngineerStore((state) => state.greetingRequest);
  const enabled = isRadioFamilyEnabled(line?.family, displaySettings);
  const sessionFor = () => sessionRef.current ?? (sessionRef.current = new LiveTtsPlaybackSession(
    new LiveTtsAudioPlayer(),
    {
      enqueueControl: useLiveEngineerStore.getState().enqueueControl,
      finishVoiceLine: useLiveEngineerStore.getState().finishVoiceLine,
      setPlayback: useLiveEngineerStore.getState().setPlayback,
      setTestLine: useLiveEngineerStore.getState().setTestLine,
    },
    (text, signal) => tts.synthesize(text, signal),
  ));

  useEffect(() => {
    sessionRef.current?.setVolume(displaySettings.radioVolume);
  }, [displaySettings.radioVolume]);

  useEffect(() => {
    if (!line) return;
    const session = sessionFor();
    session.start(line, enabled, displaySettings.radioVolume, displaySettings.radioStaticEnabled);
    return () => session.cancel();
  }, [line, enabled]);

  useEffect(() => {
    if (queuedNext) sessionRef.current?.holdChannelOpen();
  }, [queuedNext, line]);

  useEffect(() => {
    if (!testLineRequest) return;
    const language = resolveCalloutLanguage(displaySettings.liveEngineerCalloutLanguage, displaySettings.language ?? "en");
    sessionFor().playTestLine(renderRadioCheck({ language }), testLineRequest.volume);
  }, [testLineRequest]);

  useEffect(() => {
    if (!greetingRequest || !displaySettings.radioRaceEngineerEnabled) return;
    sessionFor().playTestLine(renderGreeting({ language: greetingRequest.language, seed: String(greetingRequest.id) }), displaySettings.radioVolume);
  }, [greetingRequest]);

  useEffect(() => () => {
    sessionRef.current?.dispose();
    sessionRef.current = null;
  }, []);
  return null;
}
