import { useMemo, useState } from "react";
import type { LiveEngineerReplayAnnotationV1 } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";
import { createDevSpeechTextResolver, useDevLiveTtsPlayer, useDevSpeechCatalog } from "./dev-live-tts";

export function useLiveEngineerReplayAudio() {
  const live = useDevLiveTtsPlayer(true);
  const { catalog, error: catalogError } = useDevSpeechCatalog();
  const resolver = useMemo(() => createDevSpeechTextResolver(catalog), [catalog]);
  const [error, setError] = useState<string | null>(null);

  const play = async (event: LiveEngineerReplayAnnotationV1) => {
    const text = event.renderedText?.trim() || (event.audioLineId ? resolver.fullLine(event.audioLineId) : resolver.segments(event.segmentIds));
    if (!text) {
      setError(`No spoken text for ${event.audioLineId ?? event.segmentIds.join(", ")}`);
      return;
    }
    setError(null);
    const failure = await live.speak(event.id, text);
    if (failure) setError(failure);
  };

  return {
    play,
    stop: live.stop,
    unlock: live.unlock,
    playingId: live.playing,
    error: error ?? catalogError,
    clearError: () => setError(null),
  };
}
