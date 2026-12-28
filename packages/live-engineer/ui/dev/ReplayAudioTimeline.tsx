import { useEffect, useMemo, useState } from "react";
import type { LiveEngineerReplayAnnotationV1 } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";
import { RADIO_AUDIO_CLIENT_TARGET_MS } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { replayTimeAt, type ReplayClockAnchor } from "./replay-playback";
import { cn } from "@raceiq/frontend-pure/class-names";

const FALLBACK_SPEECH_MS = 1_500;
const MIN_SPEECH_MS = 600;
const SPEECH_MS_PER_WORD = 380;
const AUDIO_TIMELINE_WINDOW_MS = 10_000;

interface ReplayAudioTimelineProps {
  events: readonly LiveEngineerReplayAnnotationV1[];
  startTimeMs: number;
  endTimeMs: number;
  currentTimeMs: number;
  playingId: string | null;
  onSeek: (event: LiveEngineerReplayAnnotationV1) => void;
  clock?: readonly ReplayClockAnchor[];
  speed?: number;
}

function formatTimelineTime(ms: number): string {
  const totalSeconds = Math.max(0, ms) / 1_000;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds - minutes * 60;
  return `${minutes}:${seconds.toFixed(3).padStart(6, "0")}`;
}

interface AudioTimelineSlice { id: string; kind: "lead" | "speech"; durationMs: number; }

function estimateSpeechMs(text: string | null): number {
  const words = text?.trim().split(/\s+/).filter(Boolean).length ?? 0;
  return words === 0 ? FALLBACK_SPEECH_MS : Math.max(MIN_SPEECH_MS, words * SPEECH_MS_PER_WORD);
}

export function audioEventSlices(event: LiveEngineerReplayAnnotationV1): AudioTimelineSlice[] {
  return [
    { id: "playback-lead", kind: "lead", durationMs: RADIO_AUDIO_CLIENT_TARGET_MS },
    { id: event.audioLineId ?? event.id, kind: "speech", durationMs: estimateSpeechMs(event.renderedText) },
  ];
}

export function audioEventDurationMs(event: LiveEngineerReplayAnnotationV1): number {
  return audioEventSlices(event).reduce((total, slice) => total + slice.durationMs, 0);
}

export function ReplayAudioTimeline({ events, startTimeMs, endTimeMs, currentTimeMs: frameTimeMs, playingId, onSeek, clock, speed = 1 }: ReplayAudioTimelineProps) {
  const [wallMs, setWallMs] = useState(() => performance.now());
  const running = Boolean(clock?.length);
  useEffect(() => {
    if (!running) return;
    let request: number;
    const tick = () => {
      setWallMs(performance.now());
      request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(request);
  }, [running]);
  const currentTimeMs = clock?.length ? Math.min(endTimeMs, Math.max(startTimeMs, replayTimeAt(clock, wallMs))) : frameTimeMs;

  const sessionDurationMs = Math.max(1, endTimeMs - startTimeMs);
  const windowDurationMs = Math.min(AUDIO_TIMELINE_WINDOW_MS, sessionDurationMs);
  const unclampedWindowStart = currentTimeMs - windowDurationMs / 2;
  const windowStartMs = Math.max(startTimeMs, Math.min(unclampedWindowStart, endTimeMs - windowDurationMs));
  const windowEndMs = windowStartMs + windowDurationMs;
  const queue = useMemo(() => {
    let availableMs = -Infinity;
    return events.map((event) => {
      let cursor = Math.max(event.timelineMs, availableMs);
      const slices: (AudioTimelineSlice & { start: number; end: number })[] = [];
      for (const slice of audioEventSlices(event)) {
        const end = cursor + slice.durationMs * speed;
        slices.push({ ...slice, start: cursor, end });
        cursor = end;
      }
      availableMs = cursor;
      return { event, slices, startMs: slices[0]!.start, endMs: cursor };
    });
  }, [events, speed]);
  const visibleEvents = queue.filter((entry) => entry.startMs < windowEndMs && entry.endMs > windowStartMs);
  let visibleSpeechCount = 0;
  const blocks = visibleEvents.flatMap(({ event, slices }) => {
    return slices.flatMap((slice, index) => {
      const { start: sliceStartMs, end: cursor } = slice;
      if (cursor <= windowStartMs || sliceStartMs >= windowEndMs) return [];
      if (slice.kind === "speech") visibleSpeechCount++;
      const left = 100 * (Math.max(sliceStartMs, windowStartMs) - windowStartMs) / windowDurationMs;
      const width = 100 * (Math.min(cursor, windowEndMs) - Math.max(sliceStartMs, windowStartMs)) / windowDurationMs;
      return [{ event, slice, index, sliceStartMs, left, width }];
    });
  });
  const playhead = Math.min(100, Math.max(0, ((currentTimeMs - windowStartMs) / windowDurationMs) * 100));

  return (
    <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-2" aria-label="Queued audio timeline">
      <div className="flex flex-col justify-center text-app-caption font-semibold uppercase tracking-wider text-app-text-muted">
        <span>Audio</span>
        <span className="font-mono font-normal normal-case">{visibleSpeechCount} lines · 10s</span>
      </div>
      <div className="relative h-14 overflow-hidden rounded border border-app-border bg-app-surface-alt/70">
        <div className="absolute inset-x-0 top-1/2 border-t border-dashed border-app-border" />
        {[25, 50, 75].map((position) => <div key={position} className="absolute inset-y-0 border-l border-app-border/60" style={{ left: `${position}%` }} aria-hidden="true" />)}
        {blocks.map(({ event, slice, index, sliceStartMs, left, width }) => {
          const elapsed = event.timelineMs - startTimeMs;
          const isPlaying = event.id === playingId || (running && sliceStartMs <= currentTimeMs && currentTimeMs < sliceStartMs + slice.durationMs * speed);
          const title = `${slice.kind}: ${slice.id} · ~${Math.round(slice.durationMs)} ms · ${formatTimelineTime(sliceStartMs - startTimeMs)}`;
          if (slice.kind === "lead") {
            return <div key={`${event.id}/${slice.id}/${index}`} className="absolute inset-y-1 z-10 overflow-hidden rounded-sm border border-app-text-muted/40 bg-app-text-muted/15" style={{ left: `${left}%`, width: `${width}%` }} title={title}><span className="block truncate px-0.5 text-app-caption uppercase text-app-text-muted">{slice.kind}</span></div>;
          }
          return (
            <button
              key={`${event.id}/${slice.id}/${index}`}
              type="button"
              className={cn("absolute inset-y-1 z-10 min-w-px overflow-hidden rounded-sm border border-app-accent/55 bg-app-accent/15 text-left shadow-sm hover:z-20 hover:border-app-accent hover:bg-app-accent/25", sliceStartMs < currentTimeMs && !isPlaying && "opacity-55", isPlaying && "border-status-success bg-status-success/20 ring-1 ring-status-success")}
              style={{ left: `${left}%`, width: `${width}%` }}
              title={title}
              aria-current={isPlaying ? "time" : undefined}
              aria-label={`Seek to line ${slice.id} at ${formatTimelineTime(elapsed)}`}
              onClick={() => onSeek(event)}
            >
              <span className="block truncate px-1 text-app-caption font-semibold leading-3">{slice.id}</span>
              <span className="block truncate px-1 font-mono text-app-caption leading-3 text-app-text-muted">~{(slice.durationMs / 1_000).toFixed(2)}s</span>
            </button>
          );
        })}
        <div className="pointer-events-none absolute inset-y-0 z-30 w-px bg-status-warning shadow-[0_0_5px_var(--status-warning)]" style={{ left: `${playhead}%` }} aria-hidden="true" />
      </div>
    </div>
  );
}
