import { useEffect, useRef } from "react";
import { useSettings } from "../bindings";
import { useLiveEngineerHost } from "../host";
import { LiveEngineerAudioPlayer } from "../audio/live-engineer-audio";
import { LiveEngineerPlaybackSession } from "../audio/playback-session";
import { LiveTtsAudioPlayer } from "../audio/live-tts-player";
import { LiveTtsPlaybackSession } from "../audio/live-tts-session";
import { useLiveEngineerStore } from "../store";
import { useLiveEngineerVoicePackStatus } from "../voice-pack";
import { usesLiveVoice } from "./live-tts-gate";
import { isRadioFamilyEnabled, isVoicePackReady } from "./radio-playback-gate";

/** Plays voice lines owned by live TTS; RadioPlaybackController skips them. */
export function LiveTtsPlaybackController() {
  const { displaySettings } = useSettings();
  const { tts } = useLiveEngineerHost();
  const packReady = isVoicePackReady(useLiveEngineerVoicePackStatus());
  const packReadyRef = useRef(packReady);
  packReadyRef.current = packReady;
  const sessionRef = useRef<LiveTtsPlaybackSession | null>(null);
  const clipSessionRef = useRef<LiveEngineerPlaybackSession | null>(null);
  const line = useLiveEngineerStore((state) => state.voiceCurrent);
  const owned = usesLiveVoice(line, displaySettings.raceEngineerVoice);
  const enabled = isRadioFamilyEnabled(line?.family, displaySettings);
  const sessionFor = () => sessionRef.current ?? (sessionRef.current = new LiveTtsPlaybackSession(
    new LiveTtsAudioPlayer(),
    {
      enqueueControl: useLiveEngineerStore.getState().enqueueControl,
      finishVoiceLine: useLiveEngineerStore.getState().finishVoiceLine,
      setPlayback: useLiveEngineerStore.getState().setPlayback,
    },
    (text, signal) => tts.synthesize(text, signal),
    {
      start: (fallbackLine, volume, radioStatic) => {
        clipSessionRef.current ??= new LiveEngineerPlaybackSession(new LiveEngineerAudioPlayer(), {
          enqueueControl: useLiveEngineerStore.getState().enqueueControl,
          finishVoiceLine: useLiveEngineerStore.getState().finishVoiceLine,
          setPlayback: useLiveEngineerStore.getState().setPlayback,
        });
        clipSessionRef.current.start(fallbackLine, true, volume, radioStatic);
      },
      cancel: () => clipSessionRef.current?.cancel(),
    },
  ));

  useEffect(() => {
    sessionRef.current?.setVolume(displaySettings.radioVolume);
  }, [displaySettings.radioVolume]);

  useEffect(() => {
    if (!line || !owned) return;
    const session = sessionFor();
    session.start(line, enabled, displaySettings.radioVolume, displaySettings.radioStaticEnabled, packReadyRef.current);
    return () => session.cancel();
  }, [line, owned, enabled]);

  useEffect(() => () => {
    sessionRef.current?.dispose();
    sessionRef.current = null;
    clipSessionRef.current?.dispose();
    clipSessionRef.current = null;
  }, []);
  return null;
}
