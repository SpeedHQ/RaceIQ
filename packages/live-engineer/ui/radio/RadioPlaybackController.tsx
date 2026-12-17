import type { LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { useEffect, useRef } from "react";
import { useSettings } from "../bindings";
import { useLiveEngineerHost } from "../host";
import { LiveTtsAudioPlayer } from "../audio/live-tts-player";
import { LiveTtsPlaybackSession } from "../audio/live-tts-session";
import { useLiveEngineerStore } from "../store";

const RADIO_CHECK_TEXT = "Radio check.";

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
  const testLineRequest = useLiveEngineerStore((state) => state.testLineRequest);
  const enabled = isRadioFamilyEnabled(line?.family, displaySettings);
  const sessionFor = () => sessionRef.current ?? (sessionRef.current = new LiveTtsPlaybackSession(
    new LiveTtsAudioPlayer(),
    {
      enqueueControl: useLiveEngineerStore.getState().enqueueControl,
      finishVoiceLine: useLiveEngineerStore.getState().finishVoiceLine,
      setPlayback: useLiveEngineerStore.getState().setPlayback,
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
    if (!testLineRequest) return;
    sessionFor().playTestLine(RADIO_CHECK_TEXT, testLineRequest.volume);
  }, [testLineRequest]);

  useEffect(() => () => {
    sessionRef.current?.dispose();
    sessionRef.current = null;
  }, []);
  return null;
}
