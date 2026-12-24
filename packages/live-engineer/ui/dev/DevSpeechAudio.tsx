import { useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { createDevSpeechTextResolver, useDevLiveTtsPlayer, useDevSpeechCatalog, type DevSpeechTextCatalog } from "./dev-live-tts";

export type SpeechClip = DevSpeechTextCatalog["clips"][number];

export interface DevSpeechAudio {
  catalog: DevSpeechTextCatalog | null;
  visibleLines: SpeechClip[];
  result: Record<string, unknown> | null;
  setResult: Dispatch<SetStateAction<Record<string, unknown> | null>>;
  playing: string | null;
  loadCatalog: (signal?: AbortSignal) => Promise<void>;
  stop: () => void;
  beginPreview: () => () => boolean;
  playSegments: (id: string, segmentIds: readonly string[]) => Promise<void>;
  playFullLine: (id: string, lineId: string) => Promise<void>;
  playClip: (id: string, segmentId: string) => Promise<void>;
}

/** Dev speech pages: lists phrases from the catalog and speaks them through Pocket TTS. */
export function useDevSpeechAudio(spotter: boolean, options: { radioStatic: boolean }): DevSpeechAudio {
  const { catalog, error, load } = useDevSpeechCatalog();
  const live = useDevLiveTtsPlayer(options.radioStatic);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const requestRef = useRef(0);
  const resolver = useMemo(() => createDevSpeechTextResolver(catalog), [catalog]);
  const visibleLines = useMemo(() => catalog?.clips.filter((clip) => spotter === clip.segmentId.startsWith("spotter.")) ?? [], [catalog, spotter]);
  const stop = () => {
    requestRef.current += 1;
    live.stop();
  };
  const beginPreview = () => {
    stop();
    const request = requestRef.current;
    return () => request === requestRef.current;
  };
  const speak = async (id: string, text: string | null, label: string) => {
    if (text === null) {
      setResult({ error: `No spoken text for ${label}`, hint: "Pocket TTS needs the line text from the phrase catalog" });
      return;
    }
    setResult((current) => current?.error ? null : current);
    const failure = await live.speak(id, text);
    if (failure) setResult({ error: failure, hint: "Pocket TTS synthesis failed" });
  };
  const playSegments = (id: string, segmentIds: readonly string[]) => speak(id, resolver.segments(segmentIds), segmentIds.join(", "));
  return {
    catalog,
    visibleLines,
    result: result ?? (error ? { error } : null),
    setResult,
    playing: live.playing,
    loadCatalog: load,
    stop,
    beginPreview,
    playSegments,
    playFullLine: (id, lineId) => speak(id, resolver.fullLine(lineId), lineId),
    playClip: (id, segmentId) => playSegments(id, [segmentId]),
  };
}
