import { useMemo, useSyncExternalStore, type CSSProperties } from "react";
import { Pause, Play } from "lucide-react";
import { useMessages } from "./host";
import { formatSignedSeconds } from "@raceiq/shared/core/delta-format";
import { useMeasuredSize } from "./dock-widgets/charts";
import type { SpectateController, ReplaySession } from "@raceiq/lap-replay-contracts";
const CHAR_WIDTH = 6.5;
const LABEL_GAP = 4;
function stamp(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${(seconds - minutes * 60).toFixed(3).padStart(6, "0")}`;
}
export function SpectatePlayback({ controller, pair }: { controller: SpectateController; pair: ReplaySession }) { const m = useMessages(); const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
const duration = Number.isFinite(snapshot.duration) ? Math.max(0, snapshot.duration) : 0;
const time = Math.max(0, Math.min(duration, snapshot.time));
const [bar, { width }] = useMeasuredSize<HTMLDivElement>();
// The replay clock always follows A's elapsed time, including position-lock mode.
const sectors = useMemo(() => {
  const times = pair.comparison.lapA.sectorTimes;
  if (!times?.length || times.some((value) => !Number.isFinite(value) || value <= 0)) return [];
  let elapsed = 0;
  return times.map((seconds, index) => {
    const start = elapsed;
    elapsed += seconds;
    const other = pair.comparison.lapB?.sectorTimes?.[index];
    const delta = pair.b && other != null && Number.isFinite(other) && other > 0 ? Math.round((seconds - other) * 1000) / 1000 : null;
    return { sector: index + 1, start, time: elapsed, seconds, delta };
  });
}, [pair]);
const lapA = pair.comparison.lapA;
const checkpoints = useMemo(() => {
  const times = lapA && "freeRoamRun" in lapA ? lapA.freeRoamRun?.checkpointsMs : undefined;
  return (times ?? []).flatMap((ms, index) => ms !== null && ms > 0 && ms / 1000 <= duration ? [{ number: index + 1, time: ms / 1000 }] : []);
}, [lapA, duration]);
return (
  <section
    className="relative z-10 flex shrink-0 flex-col gap-1 border-t border-app-border bg-app-bg px-3 pb-2 pt-2"
    aria-label={m.spectate_playback()}
    data-spectate-playback=""
    data-time={time}
    data-duration={duration}
    data-playing={snapshot.playing}
    data-seeking={snapshot.seeking}
    data-position-lock={snapshot.positionLock}
    data-a-distance={snapshot.a?.distance ?? ""}
    data-b-distance={snapshot.b?.distance ?? ""}
    data-a-time={snapshot.a?.time ?? ""}
    data-b-time={snapshot.b?.time ?? ""}
  >
    {checkpoints.length > 0 && duration > 0 && (
      <div className="relative h-4" data-replay-checkpoints="">
        {checkpoints.map((checkpoint) => {
          const label = m.spectate_checkpoint({ number: checkpoint.number, time: stamp(checkpoint.time) });
          return (
            <button
              key={checkpoint.number}
              type="button"
              data-checkpoint={checkpoint.number}
              data-checkpoint-time={checkpoint.time}
              title={label}
              aria-label={label}
              onClick={() => controller.scrub(checkpoint.time)}
              className="absolute top-1/2 flex size-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-app-surface-alt text-[10px] leading-none tabular-nums text-app-text-secondary hover:text-app-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent"
              style={{ left: `calc(8px + (100% - 16px) * ${checkpoint.time / duration})` }}
            >
              {checkpoint.number}
            </button>
          );
        })}
      </div>
    )}
    <div ref={bar} className="relative flex h-8 items-center">
      {sectors.map((sector) => {
        if (!(sector.start < duration && duration > 0)) return null;
        const gainLoss = sector.delta === null || sector.delta === 0 ? undefined : sector.delta < 0 ? "var(--delta-gain)" : "var(--delta-loss)";
        const label = m.spectate_playback_sector_short({ sector: sector.sector });
        const timeText = sector.seconds.toFixed(3);
        const deltaText = sector.delta === null ? null : formatSignedSeconds(sector.delta);
        const fullText = deltaText ? `${timeText} (${deltaText}) ${label}` : `${timeText} ${label}`;
        const available = ((Math.min(sector.time, duration) - sector.start) / duration) * Math.max(0, width - 16) - LABEL_GAP;
        const fits = (text: string) => text.length * CHAR_WIDTH <= available;
        const form = fits(fullText) ? "full" : deltaText && fits(`${deltaText} ${label}`) ? "delta" : fits(label) ? "label" : "none";
        return (
          <span
            key={sector.sector}
            data-sector-duration={sector.sector}
            title={fullText}
            className="pointer-events-none absolute top-0 -translate-x-full whitespace-nowrap text-app-compact tracking-tight tabular-nums text-app-text-muted"
            style={{
              left: `calc(8px + (100% - 16px) * ${Math.min(sector.time, duration) / duration})`,
            }}
          >
            <span className="sr-only">{fullText}</span>
            {form !== "none" && <span aria-hidden="true">
              {form === "full" && <span style={{ color: gainLoss }}>{timeText}</span>}
              {form === "full" && deltaText && <span style={{ color: gainLoss }}>{` (${deltaText})`}</span>}
              {form === "delta" && deltaText && <span style={{ color: gainLoss }}>{deltaText}</span>}
              {form !== "label" && " "}<span style={{ color: `var(--sector-${sector.sector}, var(--app-text-muted))` }}>{label}</span>
            </span>}
          </span>
        );
      })}
      {sectors.map((split, index) => index < sectors.length - 1 && split.time > 0 && split.time < duration && (
        <button
          key={split.sector}
          type="button"
          data-sector-split={split.sector}
          data-split-time={split.time}
          title={pair.b ? m.spectate_playback_split_a({ sector: split.sector, time: stamp(split.time) }) : m.spectate_playback_split({ sector: split.sector, time: stamp(split.time) })}
          aria-label={pair.b ? m.spectate_playback_split_a({ sector: split.sector, time: stamp(split.time) }) : m.spectate_playback_split({ sector: split.sector, time: stamp(split.time) })}
          onClick={() => controller.scrub(split.time)}
          className="absolute top-1/2 z-10 flex size-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center text-app-label tabular-nums text-app-text-secondary hover:text-app-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent sm:h-3 sm:w-4"
          style={{ left: `calc(8px + (100% - 16px) * ${split.time / duration})` }}
        >
          <span className="h-2 w-px bg-current" aria-hidden="true" />
        </button>
      ))}
    <input
      aria-label={m.spectate_seek()}
      className="spectate-seek h-11 w-full cursor-pointer sm:h-4"
      style={{ "--seek-progress": `calc(8px + (100% - 16px) * ${duration > 0 ? time / duration : 0})` } as CSSProperties}
      type="range"
      min={0}
      max={duration}
      step={0.001}
      value={time}
      onChange={(event) => controller.scrub(Number(event.currentTarget.value))}
    />
    </div>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-app-label">
      <button
        type="button"
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-app-text text-app-on-filled hover:bg-app-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent sm:h-8 sm:w-8"
        aria-label={snapshot.playing ? m.spectate_pause() : m.spectate_play()}
        onClick={() => (snapshot.playing ? controller.pause() : controller.play())}
      >
        {snapshot.playing ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
      </button>
      <output className="text-app-body font-medium tabular-nums text-app-text" aria-live="off">
        {stamp(time)}
      </output>
      <span className="text-app-text-secondary">/ {stamp(duration)}</span>
      <label className="ml-auto flex items-center gap-2 text-app-text-secondary">
        {m.spectate_playback_speed()}
        <select
          className="min-h-11 rounded-md border border-app-border-input bg-app-bg px-1.5 py-1 text-base text-app-text sm:min-h-0 sm:text-app-label"
          aria-label={m.spectate_playback_speed()}
          value={snapshot.speed}
          onChange={(event) => controller.setSpeed(Number(event.currentTarget.value))}
        >
          {[0.25, 0.5, 1, 1.5, 2, 4].map((speed) => (
            <option key={speed} value={speed}>
              {speed}×
            </option>
          ))}
        </select>
      </label>
    </div>
  </section>
); }
