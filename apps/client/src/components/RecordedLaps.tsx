import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { ProcessingStatus } from "@raceiq/client-ui/ProcessingStatus";
import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import { useNavigate } from "@tanstack/react-router";
import { m } from "@raceiq/client-platform/messages";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { storedLapsSectorCount } from "@raceiq/client-platform/format/lap-sectors";
import { useGameRoute } from "@raceiq/client-platform/stores/game";
import { Button } from "@raceiq/client-ui/button";

function isEligiblePaceLap(lap: LapMeta): boolean {
  return lap.isValid && Number.isFinite(lap.lapTime) && lap.lapTime > 0 && isPaceLap(lap.classification) && !lap.experimentExcluded;
}

function formatLapTime(seconds: number): string {
  if (seconds <= 0) return "-:--.---";
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toFixed(3).padStart(6, "0")}`;
}

const BOXED = {
  root: "border-b border-app-border",
  head: "gap-x-2 px-3 text-xs text-app-text-dim uppercase tracking-wider border-b border-app-border/50",
  rows: "divide-y divide-app-border/30",
  row: "gap-x-2 px-3",
  lapWidth: "w-10",
  lap: "text-xs font-mono",
  sector: "text-sm font-mono",
  time: "text-base font-mono font-bold",
  deltaWidth: "w-14",
  delta: "text-xs text-app-text-dim font-mono",
  replay: "w-16",
  button: "!px-1.5 !py-0.5",
};

/** Text size comes from the card; the columns start and end at its inner edge. */
const BARE = {
  root: "min-w-[26em]",
  head: "sticky top-0 z-10 gap-x-[0.5em] bg-app-card text-app-text-secondary",
  rows: "",
  row: "gap-x-[0.5em]",
  lapWidth: "w-[2em]",
  lap: "",
  sector: "",
  time: "font-semibold",
  deltaWidth: "w-[3.6em]",
  delta: "text-app-text-secondary",
  replay: "w-[4em]",
  button: "!h-auto !rounded-full !border-transparent bg-app-card-raised !px-[0.8em] !py-[0.35em] !text-[0.75em] text-app-text-secondary hover:bg-app-selected hover:text-app-text",
};

function sectorColor(time: number, bestTime: number): string {
  if (time <= 0) return "text-app-text-dim";
  if (bestTime > 0 && time <= bestTime) return "text-(--lap-pace-best)";
  if (bestTime > 0 && time - bestTime < 0.3) return "text-(--lap-pace-on-target)";
  if (bestTime > 0 && time - bestTime < 1.0) return "text-(--lap-pace-average)";
  return "text-app-text-secondary";
}

function lapTimeColor(delta: number | null): string {
  if (delta === null || delta >= 1.5) return "text-(--lap-pace-off-target)";
  if (delta === 0) return "text-(--lap-pace-best)";
  return delta < 0.5 ? "text-(--lap-pace-on-target)" : "text-app-text";
}

function deltaText(delta: number | null): string {
  if (delta === null) return "—";
  return delta === 0 ? "PB" : `+${delta.toFixed(3)}`;
}

function LapNumberCell({ lap, className }: { lap: LapMeta; className: string }) {
  return (
    <span
      className={`${className} tabular-nums flex items-center gap-1 ${lap.isValid ? "text-app-text-muted" : "text-status-danger"}`}
      title={!lap.isValid ? (lap.invalidReason ?? m.analyse_import_invalid_badge()) : undefined}
    >
      {!lap.isValid && <span className="text-status-danger leading-none">✕</span>}
      {lap.lapNumber}
    </span>
  );
}

interface RecordedLapRowProps {
  lap: LapMeta;
  bare: boolean;
  gridTemplateColumns: string;
  sectorLabels: readonly string[];
  /** Zero until there is a pace lap. */
  best: number;
  bestSectors: readonly number[];
  onReplay: () => void;
  onRefreshProcessing: () => void;
}

function RecordedLapRow({ lap, bare, gridTemplateColumns, sectorLabels, best, bestSectors, onReplay, onRefreshProcessing }: RecordedLapRowProps) {
  const style = bare ? BARE : BOXED;
  const eligible = isEligiblePaceLap(lap);
  const delta = eligible && best > 0 ? lap.lapTime - best : null;
  const { processing } = lap;
  const state = processing?.state;
  const ready = state === "ready";
  const pending = processing == null || state === "queued" || state === "processing";
  return (
    <div className={`grid items-center py-1.5 ${style.row}`} style={{ gridTemplateColumns }} aria-busy={pending}>
      <LapNumberCell lap={lap} className={`${style.lapWidth} ${style.lap}`} />
      {sectorLabels.map((label, index) => {
        const time = lap.sectorTimes?.[index] ?? 0;
        return (
          <span key={label} className={`${style.sector} tabular-nums text-right ${eligible ? sectorColor(time, bestSectors[index]) : "text-app-text-secondary"}`}>
            {time > 0 ? time.toFixed(3) : "—"}
          </span>
        );
      })}
      <span className={`${style.time} tabular-nums text-right ${lapTimeColor(delta)}`}>{formatLapTime(lap.lapTime)}</span>
      <span className={`${style.deltaWidth} ${style.delta} tabular-nums text-right`}>{deltaText(delta)}</span>
      <div className={`flex items-center justify-end ${style.replay}`}>
        <ReplayLapButton hasSession={lap.sessionId != null} ready={ready} bare={bare} onReplay={onReplay} />
      </div>
      {!ready && <div className="col-span-full"><ProcessingStatus processing={processing} loading={processing == null} onRefresh={onRefreshProcessing} /></div>}
    </div>
  );
}

function ReplayLapButton({ hasSession, ready, bare, onReplay }: { hasSession: boolean; ready: boolean; bare: boolean; onReplay: () => void }) {
  return (
    <Button
      disabled={!hasSession || !ready}
      title={hasSession ? undefined : m.lap_replay_unavailable_session()}
      onClick={onReplay}
      variant={bare ? "app-ghost" : "app-primary"}
      size="app-sm"
      className={(bare ? BARE : BOXED).button}
    >
      {m.sessions_replay_lap()}
    </Button>
  );
}

interface RecordedLapsProps {
  laps: LapMeta[];
  trackId?: string;
  maxLaps?: number;
  /** Leaves out the title bar and sizes the columns for a card that already has both. */
  bare?: boolean;
}

export function RecordedLaps({ laps, trackId, maxLaps = 15, bare = false }: RecordedLapsProps) {
  const navigate = useNavigate({ from: "/" });
  const gameRoute = useGameRoute();
  const queryClient = useQueryClient();
  const refreshProcessing = useCallback(() => {
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.laps }),
      queryClient.invalidateQueries({ queryKey: queryKeys.sessions }),
    ]);
  }, [queryClient]);

  // Filter by track if provided, otherwise use all
  const filteredLaps = trackId != null ? laps.filter((l) => l.trackId === trackId) : laps;

  const sorted = [...filteredLaps].sort((a, b) => b.lapNumber - a.lapNumber).slice(0, maxLaps);
  const sectorCount = storedLapsSectorCount(filteredLaps);
  const sectorLabels = Array.from({ length: sectorCount }, (_, index) => `S${index + 1}`);
  const style = bare ? BARE : BOXED;
  const timeColumn = bare ? "minmax(0,1.3fr)" : "minmax(0,1fr)";
  const gridTemplateColumns = sectorCount > 0 ? `auto repeat(${sectorCount}, minmax(0,1fr)) ${timeColumn} auto auto` : "auto minmax(0,1fr) auto auto";

  const paceLaps = filteredLaps.filter(isEligiblePaceLap);
  const best = paceLaps.length > 0 ? Math.min(...paceLaps.map((l) => l.lapTime)) : 0;

  const bestSectors = Array.from({ length: sectorCount }, (_, index) => {
    const times = paceLaps.map((lap) => lap.sectorTimes?.[index] ?? 0).filter((time) => Number.isFinite(time) && time > 0);
    return times.length > 0 ? Math.min(...times) : 0;
  });

  if (bare && sorted.length === 0) return null;

  return (
    <div className={style.root}>
      {!bare && <div className="p-2 border-b border-app-border flex items-center justify-between">
        <h2 className="text-xs font-semibold text-app-text-muted uppercase tracking-wider">{m.laps_recorded_title()}</h2>
      </div>}
      {sorted.length === 0 ? (
        <div className="p-3 text-center text-xs text-app-text-dim">{m.laps_none_completed()}</div>
      ) : (
        <>
          <div className={`grid py-1 ${style.head}`} style={{ gridTemplateColumns }}>
            <div className={style.lapWidth}>{m.label_lap()}</div>
            {sectorLabels.map((label) => (
              <div key={label} className="text-right">
                {label}
              </div>
            ))}
            <div className="text-right">{m.label_time()}</div>
            <div className={`text-right ${style.deltaWidth}`}>{m.label_delta()}</div>
            <div className={style.replay}></div>
          </div>
          <div className={style.rows}>
            {sorted.map((lap) => (
              <RecordedLapRow
                key={lap.id}
                lap={lap}
                bare={bare}
                gridTemplateColumns={gridTemplateColumns}
                sectorLabels={sectorLabels}
                best={best}
                bestSectors={bestSectors}
                onReplay={() => void navigate({ to: `${gameRoute}/sessions/${lap.sessionId}/replay/${lap.id}` as never })}
                onRefreshProcessing={refreshProcessing}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
