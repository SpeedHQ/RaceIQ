import { useEffect, useMemo, useRef, useState } from "react";
import { useSettings } from "../bindings";
import { LiveTtsAudioPlayer } from "../audio/live-tts-player";
import { useLiveEngineerHost } from "../host";
import type { DevSpeechAudio } from "./DevSpeechAudio";
import { useLiveEngineerDevHost } from "./host";
import type { useLiveEngineerReplayAudio } from "./replay-audio";

export interface DevSpeechTextCatalog {
  qwenClips: ReadonlyArray<{ segmentId: string; spokenText: string }>;
  fullLines: ReadonlyArray<{ lineId: string; spokenText: string }>;
  oracles?: ReadonlyArray<{ oracleId: string; text: string }>;
}

export interface DevSpeechTextResolver {
  segments(segmentIds: readonly string[]): string | null;
  fullLine(lineId: string): string | null;
  oracle(oracleId: string): string | null;
}

export function createDevSpeechTextResolver(catalog: DevSpeechTextCatalog | null | undefined): DevSpeechTextResolver {
  const clips = new Map(catalog?.qwenClips.map((clip) => [clip.segmentId, clip.spokenText]));
  const lines = new Map(catalog?.fullLines.map((line) => [line.lineId, line.spokenText]));
  const oracles = new Map(catalog?.oracles?.map((oracle) => [oracle.oracleId, oracle.text]));
  const clean = (value: string | undefined) => value?.trim() || null;
  return {
    segments(segmentIds) {
      const parts = segmentIds.map((id) => clean(clips.get(id)));
      return segmentIds.length > 0 && parts.every((part) => part !== null) ? parts.join(" ") : null;
    },
    fullLine: (lineId) => clean(lines.get(lineId)),
    oracle: (oracleId) => clean(oracles.get(oracleId)),
  };
}

/** Synthesizes text through the host Pocket TTS and plays it through the radio chain. */
export function useDevLiveTtsPlayer(radioStatic: boolean) {
  const { tts } = useLiveEngineerHost();
  const { displaySettings } = useSettings();
  const [playing, setPlaying] = useState<string | null>(null);
  const playerRef = useRef<LiveTtsAudioPlayer | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestRef = useRef(0);
  const enabled = displaySettings.raceEngineerVoice === "live-tts";

  const stop = () => {
    requestRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    playerRef.current?.stop();
    setPlaying(null);
  };

  const speak = async (id: string, text: string): Promise<string | null> => {
    stop();
    const request = requestRef.current;
    const current = () => request === requestRef.current;
    const abort = new AbortController();
    abortRef.current = abort;
    setPlaying(id);
    try {
      const player = playerRef.current ??= new LiveTtsAudioPlayer();
      player.setVolume(displaySettings.radioVolume);
      await player.unlock();
      const buffer = await player.decode(await tts.synthesize(text, abort.signal));
      if (!current()) return null;
      await player.play(buffer, radioStatic && displaySettings.radioStaticEnabled);
      return null;
    } catch (error) {
      return current() ? (error instanceof Error ? error.message : String(error)) : null;
    } finally {
      if (current()) setPlaying(null);
    }
  };

  const unlock = async () => { await (playerRef.current ??= new LiveTtsAudioPlayer()).unlock(); };

  useEffect(() => () => {
    abortRef.current?.abort();
    playerRef.current?.dispose();
    playerRef.current = null;
  }, []);

  return { enabled, playing, speak, stop, unlock };
}

/** Wraps dev speech audio: with Pocket TTS selected every play call speaks the line's text live instead of playing clips. */
export function useDevSpeechLiveTts(audio: DevSpeechAudio, options: { radioStatic: boolean }): DevSpeechAudio {
  const live = useDevLiveTtsPlayer(options.radioStatic);
  const resolver = useMemo(() => createDevSpeechTextResolver(audio.catalog), [audio.catalog]);
  const sourceResolvers = useRef(new Map<string, Promise<DevSpeechTextResolver>>());
  if (!live.enabled) return audio;
  type Source = Parameters<DevSpeechAudio["playOracle"]>[2];
  const resolverFor = (source: Source): Promise<DevSpeechTextResolver> => {
    if (!source) return Promise.resolve(resolver);
    let pending = sourceResolvers.current.get(source.url);
    if (!pending) {
      pending = fetch(source.url)
        .then((response) => response.ok ? response.json() as Promise<{ clips?: DevSpeechTextCatalog["qwenClips"]; fullLines?: DevSpeechTextCatalog["fullLines"]; oracles?: DevSpeechTextCatalog["oracles"] }> : Promise.reject(new Error(`HTTP ${response.status}`)))
        .then((manifest) => createDevSpeechTextResolver({ qwenClips: manifest.clips ?? [], fullLines: manifest.fullLines ?? [], oracles: manifest.oracles ?? [] }));
      pending.catch(() => sourceResolvers.current.delete(source.url));
      sourceResolvers.current.set(source.url, pending);
    }
    return pending;
  };
  const speakFrom = async (id: string, source: Source, pick: (resolver: DevSpeechTextResolver) => string | null, label: string) => {
    try {
      await speak(id, pick(await resolverFor(source)), label);
    } catch (error) {
      audio.setResult({ error: `Could not load line text: ${error instanceof Error ? error.message : String(error)}`, hint: "Pocket TTS needs the line text from the audio catalog" });
    }
  };
  const speak = async (id: string, text: string | null, label: string) => {
    if (text === null) {
      audio.setResult({ error: `No spoken text for ${label}`, hint: "Pocket TTS needs the line text from the audio catalog" });
      return;
    }
    audio.stop();
    audio.setResult((current) => current?.error ? null : current);
    const error = await live.speak(id, text);
    if (error) audio.setResult({ error, hint: "Pocket TTS synthesis failed" });
  };
  const playSegments: DevSpeechAudio["playSegments"] = (id, segmentIds, source) => speakFrom(id, source, (r) => r.segments(segmentIds), segmentIds.join(", "));
  return {
    ...audio,
    playing: audio.playing ?? live.playing,
    stop: () => { live.stop(); audio.stop(); },
    beginPreview: () => { live.stop(); return audio.beginPreview(); },
    playSegments,
    playFullLine: (id, lineId, source) => speakFrom(id, source, (r) => r.fullLine(lineId), lineId),
    playOracle: (id, oracleId, source) => speakFrom(id, source, (r) => r.oracle(oracleId), oracleId),
    playQwenClip: (id, segmentId) => playSegments(id, [segmentId]),
    playQwenSegments: (id, segmentIds) => playSegments(id, segmentIds),
  };
}

type ReplayAudio = ReturnType<typeof useLiveEngineerReplayAudio>;

/** Replay-page equivalent: loads the dev catalog for line text when Pocket TTS is selected. */
export function useReplayLiveTts(audio: ReplayAudio): ReplayAudio {
  const live = useDevLiveTtsPlayer(true);
  const { authenticatedFetch } = useLiveEngineerDevHost();
  const [catalog, setCatalog] = useState<DevSpeechTextCatalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!live.enabled || catalog) return;
    const controller = new AbortController();
    void authenticatedFetch("/api/dev/live-engineer/catalog", { signal: controller.signal })
      .then(async (response) => { if (!response.ok) throw new Error("Qwen audio catalog unavailable"); setCatalog(await response.json() as DevSpeechTextCatalog); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => controller.abort();
  }, [live.enabled, catalog, authenticatedFetch]);
  const resolver = useMemo(() => createDevSpeechTextResolver(catalog), [catalog]);
  if (!live.enabled) return audio;
  const speak = async (id: string, text: string | null, label: string) => {
    if (text === null) { setError(`No spoken text for ${label}`); return; }
    audio.stop();
    setError(null);
    const failure = await live.speak(id, text);
    if (failure) setError(failure);
  };
  return {
    ...audio,
    playingId: audio.playingId ?? live.playing,
    error: audio.error ?? error,
    clearError: () => { setError(null); audio.clearError(); },
    stop: () => { live.stop(); audio.stop(); },
    unlock: async () => { await audio.unlock(); await live.unlock(); },
    play: (id, segmentIds) => speak(id, resolver.segments(segmentIds), segmentIds.join(", ")),
    playFullLine: (id, lineId) => speak(id, resolver.fullLine(lineId), lineId),
  };
}
