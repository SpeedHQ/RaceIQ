import { useMemo, useSyncExternalStore } from "react";
import { Pause, Play } from "lucide-react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import type { ReplayPartRange, ReplayPartsLoading, SpectateController, SpectateLapParts, ReplaySession } from "@raceiq/lap-replay-contracts";
import { ReplayFieldControl, type ReplayField } from "./replay-field-react";
function stamp(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${(seconds - minutes * 60).toFixed(3).padStart(6, "0")}`;
}
function sectorSplits(pair: ReplaySession) {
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
}
function reachedCheckpoints(lapA: ReplaySession["comparison"]["lapA"], duration: number) {
  const times = lapA && "freeRoamRun" in lapA ? lapA.freeRoamRun?.checkpointsMs : undefined;
  return (times ?? []).flatMap((ms, index) => ms !== null && ms > 0 && ms / 1000 <= duration ? [{ number: index + 1, time: ms / 1000 }] : []);
}
function Checkpoints({ checkpoints, duration, onSeek }: { checkpoints: readonly { number: number; time: number }[]; duration: number; onSeek: (time: number) => void }) {
  if (checkpoints.length === 0 || duration <= 0) return null;
  return (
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
            onClick={() => onSeek(checkpoint.time)}
            className="absolute top-1/2 flex size-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-app-surface-alt text-[10px] leading-none tabular-nums text-app-text-secondary hover:text-app-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent"
            style={{ left: `calc(8px + (100% - 16px) * ${checkpoint.time / duration})` }}
          >
            {checkpoint.number}
          </button>
        );
      })}
    </div>
  );
}
function SectorMarkers({ sectors, duration, compared, onSeek }: { sectors: ReturnType<typeof sectorSplits>; duration: number; compared: boolean; onSeek: (time: number) => void }) {
  return (
    <>
      {sectors.map((sector) => sector.start < duration && duration > 0 && (
        <span
          key={sector.sector}
          data-sector-duration={sector.sector}
          className="pointer-events-none absolute top-0 -translate-x-full whitespace-nowrap text-app-compact tracking-tight tabular-nums text-app-text-muted"
          style={{
            left: `calc(8px + (100% - 16px) * ${Math.min(sector.time, duration) / duration})`,
          }}
        >
          <span style={{ color: sector.delta === null || sector.delta === 0 ? undefined : sector.delta < 0 ? "var(--status-success)" : "var(--status-danger)" }}>
            {sector.seconds.toFixed(3)}
          </span>
          {sector.delta !== null && <span style={{ color: sector.delta === 0 ? undefined : sector.delta < 0 ? "var(--status-success)" : "var(--status-danger)" }}>
            {` (${sector.delta > 0 ? "+" : ""}${sector.delta.toFixed(3)} s)`}
          </span>}
          {" "}<span style={{ color: `var(--sector-${sector.sector}, var(--app-text-muted))` }}>S{sector.sector}</span>
        </span>
      ))}
      {sectors.map((split, index) => index < sectors.length - 1 && split.time > 0 && split.time < duration && (
        <button
          key={split.sector}
          type="button"
          data-sector-split={split.sector}
          data-split-time={split.time}
          title={`S${split.sector} · ${stamp(split.time)}${compared ? " (A)" : ""}`}
          aria-label={`S${split.sector} · ${stamp(split.time)}${compared ? " (A)" : ""}`}
          onClick={() => onSeek(split.time)}
          className="absolute top-1/2 z-10 flex size-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center text-app-label tabular-nums text-app-text-secondary hover:text-app-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent sm:h-3 sm:w-4"
          style={{ left: `calc(8px + (100% - 16px) * ${split.time / duration})` }}
        >
          <span className="h-2 w-px bg-current" aria-hidden="true" />
        </button>
      ))}
    </>
  );
}
function LoadedStretches({ parts, duration }: { parts: SpectateLapParts; duration: number }) {
  if (parts.complete || duration <= 0) return null;
  return (
    <div className="pointer-events-none absolute inset-x-2 bottom-0.5 h-0.5 bg-app-border" aria-hidden="true">
      {parts.stretches.map(({ start, end }) => (
        <span key={start} className="absolute inset-y-0 bg-app-accent" style={{ left: `${start / duration * 100}%`, width: `${(end - start) / duration * 100}%` }} />
      ))}
    </div>
  );
}
function FailedParts({ loading, parts }: { loading: ReplayPartsLoading; parts: readonly ReplayPartRange[] }) {
  const ranges = loading.failedParts.flatMap((index) => {
    const part = parts[index];
    return part ? [`${stamp(part.startSeconds)}–${stamp(part.endSeconds)}`] : [];
  });
  if (ranges.length === 0) return null;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-app-label text-status-danger">
      {m.spectate_parts_failed({ ranges: ranges.join(", ") })}
      <Button type="button" variant="app-outline" size="app-sm" onClick={loading.retry}>{m.spectate_retry()}</Button>
    </div>
  );
}
function PartsStatus({ parts, loading }: { parts: SpectateLapParts; loading?: ReplayPartsLoading }) {
  const { list } = parts.source;
  return (
    <>
      {list.parts.length > 1 && <span role="status" className="sr-only">{parts.complete ? m.spectate_lap_loaded() : m.spectate_lap_loading()}</span>}
      {loading && <FailedParts loading={loading} parts={list.parts} />}
    </>
  );
}
function PlayButton({ playing, controller }: { playing: boolean; controller: SpectateController }) {
  return (
    <button
      type="button"
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-sm border border-app-border-input text-app-text hover:text-app-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent sm:h-8 sm:w-8"
      aria-label={playing ? m.spectate_pause() : m.spectate_play()}
      onClick={() => (playing ? controller.pause() : controller.play())}
    >
      {playing ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
    </button>
  );
}
function SpeedSelect({ speed, controller }: { speed: number; controller: SpectateController }) {
  return (
    <label className="ml-auto flex items-center gap-2 text-app-text-secondary">
      {m.spectate_playback_speed()}
      <select
        className="min-h-11 rounded-sm border border-app-border-input bg-app-surface px-1.5 py-1 text-base text-app-text sm:min-h-0 sm:text-app-label"
        aria-label={m.spectate_playback_speed()}
        value={speed}
        onChange={(event) => controller.setSpeed(Number(event.currentTarget.value))}
      >
        {[0.25, 0.5, 1, 1.5, 2, 4].map((option) => (
          <option key={option} value={option}>
            {option}×
          </option>
        ))}
      </select>
    </label>
  );
}
export function SpectatePlayback({ controller, pair, field, loading }: { controller: SpectateController; pair: ReplaySession; field?: ReplayField; loading?: ReplayPartsLoading }) { const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
const duration = Number.isFinite(snapshot.duration) ? Math.max(0, snapshot.duration) : 0;
const time = Math.max(0, Math.min(duration, snapshot.time));
// The replay clock always follows A's elapsed time, including position-lock mode.
const sectors = useMemo(() => sectorSplits(pair), [pair]);
const { parts } = pair.a;
const lapA = pair.comparison.lapA;
const checkpoints = useMemo(() => reachedCheckpoints(lapA, duration), [lapA, duration]);
return (
  <section
    className="relative z-10 flex shrink-0 flex-col gap-2 border-t border-app-border bg-app-bg px-3 pb-3 pt-2"
    aria-label={m.spectate_playback()}
    data-spectate-playback=""
    data-time={time}
    data-duration={duration}
    data-playing={snapshot.playing}
    data-seeking={snapshot.seeking}
    data-waiting={snapshot.waiting}
    data-lap-complete={parts?.complete ?? true}
    data-loaded={parts?.stretches.map(({ start, end }) => `${start}-${end}`).join(" ")}
    data-position-lock={snapshot.positionLock}
    data-a-distance={snapshot.a?.distance ?? ""}
    data-b-distance={snapshot.b?.distance ?? ""}
    data-a-time={snapshot.a?.time ?? ""}
    data-b-time={snapshot.b?.time ?? ""}
  >
    <Checkpoints checkpoints={checkpoints} duration={duration} onSeek={(target) => controller.scrub(target)} />
    <div className="relative flex h-8 items-center">
      <SectorMarkers sectors={sectors} duration={duration} compared={pair.b !== null} onSeek={(target) => controller.scrub(target)} />
    {parts && <LoadedStretches parts={parts} duration={duration} />}
    <input
      aria-label={m.spectate_seek()}
      className="h-11 w-full cursor-pointer accent-app-accent sm:h-1.5"
      type="range"
      min={0}
      max={duration}
      step={0.001}
      value={time}
      onChange={(event) => controller.scrub(Number(event.currentTarget.value))}
    />
    </div>
    {parts && <PartsStatus parts={parts} loading={loading} />}
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-app-label">
      <PlayButton playing={snapshot.playing} controller={controller} />
      <output className="tabular-nums text-app-text" aria-live="off">
        {stamp(time)}
      </output>
      <span className="text-app-text-secondary">/ {stamp(duration)}</span>
      {snapshot.waiting && <span className="text-app-text-muted">{m.spectate_part_loading()}</span>}
      {field && <ReplayFieldControl field={field} />}
      <SpeedSelect speed={snapshot.speed} controller={controller} />
    </div>
  </section>
); }
