import { useCallback, useEffect, useRef, useState } from "react";
import { useSettings } from "../bindings";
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

async function playWav(wav: Blob, volume: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const url = URL.createObjectURL(wav);
  const audio = new Audio(url);
  audio.volume = volume;
  const ended = new Promise<void>((resolve, reject) => {
    audio.addEventListener("ended", () => resolve());
    audio.addEventListener("error", () => reject(new Error("Rendered audio could not be decoded")));
    signal.addEventListener("abort", () => {
      audio.pause();
      reject(signal.reason);
    });
  });
  try {
    await Promise.all([audio.play(), ended]);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Plays text as the backend renders it for the radio. */
export function useDevLiveTtsPlayer(radioStatic: boolean) {
  const { authenticatedFetch } = useLiveEngineerDevHost();
  const { displaySettings } = useSettings();
  const [playing, setPlaying] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const stop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setPlaying(null);
  };

  const speak = async (id: string, text: string): Promise<string | null> => {
    stop();
    const abort = new AbortController();
    abortRef.current = abort;
    setPlaying(id);
    try {
      const response = await authenticatedFetch("/api/dev/live-engineer/radio-render", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, radioStatic: radioStatic && displaySettings.radioStaticEnabled }),
        signal: abort.signal,
      });
      if (!response.ok) throw new Error(`Pocket TTS synthesis failed (${response.status})`);
      await playWav(await response.blob(), displaySettings.radioVolume, abort.signal);
      return null;
    } catch (error) {
      if (abort.signal.aborted) return null;
      return error instanceof Error ? error.message : String(error);
    } finally {
      if (abortRef.current === abort) setPlaying(null);
    }
  };

  useEffect(() => () => abortRef.current?.abort(), []);

  return { playing, speak, stop };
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
