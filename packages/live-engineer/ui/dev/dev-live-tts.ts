import { useCallback, useEffect, useRef, useState } from "react";
import { useSettings } from "../bindings";
import { LiveTtsAudioPlayer } from "../audio/live-tts-player";
import { useLiveEngineerHost } from "../host";
import { useLiveEngineerDevHost } from "./host";

export interface DevSpeechTextCatalog {
  clips: ReadonlyArray<{ segmentId: string; spokenText: string; role?: string }>;
  fullLines: ReadonlyArray<{ lineId: string; spokenText: string }>;
  oracles?: ReadonlyArray<{ oracleId: string; text: string }>;
}

export interface DevSpeechTextResolver {
  segments(segmentIds: readonly string[]): string | null;
  fullLine(lineId: string): string | null;
  oracle(oracleId: string): string | null;
}

export function createDevSpeechTextResolver(catalog: DevSpeechTextCatalog | null | undefined): DevSpeechTextResolver {
  const clips = new Map(catalog?.clips.map((clip) => [clip.segmentId, clip.spokenText]));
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
      const radio = radioStatic && displaySettings.radioStaticEnabled;
      await player.play(buffer, { keyup: radio, release: radio });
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

  return { playing, speak, stop, unlock };
}

/** Loads the phrase catalog the dev pages list and speak. */
export function useDevSpeechCatalog() {
  const { authenticatedFetch } = useLiveEngineerDevHost();
  const [catalog, setCatalog] = useState<DevSpeechTextCatalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await authenticatedFetch("/api/dev/live-engineer/catalog", { signal });
      if (!response.ok) throw new Error("Phrase catalog unavailable");
      const next = await response.json() as DevSpeechTextCatalog;
      if (!signal?.aborted) { setCatalog(next); setError(null); }
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [authenticatedFetch]);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  return { catalog, error, load };
}
