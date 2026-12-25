import type { LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { renderGreeting, renderRadioCheck } from "@raceiq/live-engineer-core/live-engineer-renderer";
import { resolveCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { isRadioEnabledForAnyGame, radioCalloutsForGame, type RadioCalloutSettings } from "@raceiq/shared/racing/radio-callouts";
import { useEffect, useRef, useState } from "react";
import { useSettings } from "../bindings";
import { useLiveEngineerHost } from "../host";
import { EngineerSpeechSink } from "../audio/engineer-speech-sink";
import { LiveTtsAudioPlayer } from "../audio/live-tts-player";
import { LiveTtsPlaybackSession } from "../audio/live-tts-session";
import { RadioSpeechPlayer } from "../audio/radio-speech-player";
import { useLiveEngineerStore } from "../store";

function isRadioFamilyEnabled(
  line: LiveEngineerVoiceLineMessageV3 | null | undefined,
  settings: RadioCalloutSettings,
): boolean {
  if (!line) return false;
  const callout = line.family === "spotter" ? "spotter" : "raceEngineer";
  return line.gameId ? radioCalloutsForGame(settings, line.gameId)[callout] : isRadioEnabledForAnyGame(settings, callout);
}

function useEngineerAnswers(): void {
  const { displaySettings } = useSettings();
  const { questions } = useLiveEngineerHost();
  const answersEnabled = isRadioEnabledForAnyGame(displaySettings, "raceEngineer");
  const [answers] = useState(() => new EngineerSpeechSink({
    openStream: questions.openSpeech,
    createPlayer: () => new RadioSpeechPlayer(),
    report: (status) => useLiveEngineerStore.getState().enqueueControl(status),
  }));

  useEffect(() => answers.setVolume(displaySettings.radioVolume), [answers, displaySettings.radioVolume]);

  useEffect(() => answers.setEnabled(answersEnabled), [answers, answersEnabled]);

  // Outside React rendering, so a stop takes effect before the callout that follows it.
  useEffect(() => {
    const unsubscribe = useLiveEngineerStore.subscribe((state, previous) => {
      if (state.engineerSpeech !== previous.engineerSpeech) answers.receive(state.engineerSpeech);
    });
    return () => {
      unsubscribe();
      answers.dispose();
    };
  }, [answers]);
}

export function RadioPlaybackController() {
  const { displaySettings } = useSettings();
  const { tts } = useLiveEngineerHost();
  const sessionRef = useRef<LiveTtsPlaybackSession | null>(null);
  const line = useLiveEngineerStore((state) => state.voiceCurrent);
  const queuedNext = useLiveEngineerStore((state) => state.voiceQueue.length > 0);
  const testLineRequest = useLiveEngineerStore((state) => state.testLineRequest);
  const greetingRequest = useLiveEngineerStore((state) => state.greetingRequest);
  const enabled = isRadioFamilyEnabled(line, displaySettings);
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

  useEngineerAnswers();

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
    if (!greetingRequest || !isRadioEnabledForAnyGame(displaySettings, "raceEngineer")) return;
    sessionFor().playTestLine(renderGreeting({ language: greetingRequest.language, seed: String(greetingRequest.id) }), displaySettings.radioVolume);
  }, [greetingRequest]);

  useEffect(() => () => {
    sessionRef.current?.dispose();
    sessionRef.current = null;
  }, []);
  return null;
}
