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

interface RecordedLapsProps {
  laps: LapMeta[];
  trackId?: string;
  maxLaps?: number;
}

export function RecordedLaps({ laps, trackId, maxLaps = 15 }: RecordedLapsProps) {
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
  const gridTemplateColumns = sectorCount > 0 ? `auto repeat(${sectorCount}, minmax(0,1fr)) minmax(0,1fr) auto auto` : "auto minmax(0,1fr) auto auto";

  const paceLaps = filteredLaps.filter(isEligiblePaceLap);
  const best = paceLaps.length > 0 ? Math.min(...paceLaps.map((l) => l.lapTime)) : 0;

  const bestSectors = Array.from({ length: sectorCount }, (_, index) => {
    const times = paceLaps.map((lap) => lap.sectorTimes?.[index] ?? 0).filter((time) => Number.isFinite(time) && time > 0);
    return times.length > 0 ? Math.min(...times) : 0;
  });

  const sectorColor = (time: number, bestTime: number) => {
    if (time <= 0) return "text-app-text-dim";
    if (bestTime > 0 && time <= bestTime) return "text-(--lap-pace-best)";
    if (bestTime > 0 && time - bestTime < 0.3) return "text-(--lap-pace-on-target)";
    if (bestTime > 0 && time - bestTime < 1.0) return "text-(--lap-pace-average)";
    return "text-app-text-secondary";
  };

  return (
    <div className="border-b border-app-border">
      <div className="p-2 border-b border-app-border flex items-center justify-between">
        <h2 className="text-xs font-semibold text-app-text-muted uppercase tracking-wider">{m.laps_recorded_title()}</h2>
      </div>
      {sorted.length === 0 ? (
        <div className="p-3 text-center text-xs text-app-text-dim">{m.laps_none_completed()}</div>
      ) : (
        <>
          <div className="grid gap-x-2 px-3 py-1 text-xs text-app-text-dim uppercase tracking-wider border-b border-app-border/50" style={{ gridTemplateColumns }}>
            <div className="w-10">{m.label_lap()}</div>
            {sectorLabels.map((label) => (
              <div key={label} className="text-right">
                {label}
              </div>
            ))}
            <div className="text-right">{m.label_time()}</div>
            <div className="text-right w-14">{m.label_delta()}</div>
            <div className="w-16"></div>
          </div>
          <div className="divide-y divide-app-border/30">
            {sorted.map((l) => {
              const eligible = isEligiblePaceLap(l);
              const delta = eligible && best > 0 ? l.lapTime - best : null;
              const isBest = delta === 0;
              const timeColor = isBest ? "text-(--lap-pace-best)" : delta != null && delta < 0.5 ? "text-(--lap-pace-on-target)" : delta != null && delta < 1.5 ? "text-app-text" : "text-(--lap-pace-off-target)";
              const processing = l.processing;
              const processingLoading = processing == null;
              const ready = processing?.state === "ready";
              const pending = processing == null || processing.state === "queued" || processing.state === "processing";
              return (
                <div key={l.id} className="grid gap-x-2 px-3 py-1.5 items-center" style={{ gridTemplateColumns }} aria-busy={pending}>
                  <span
                    className={`text-xs font-mono w-10 flex items-center gap-1 ${l.isValid ? "text-app-text-muted" : "text-status-danger"}`}
                    title={!l.isValid ? (l.invalidReason ?? "invalid") : undefined}
                  >
                    {!l.isValid && <span className="text-status-danger leading-none">✕</span>}
                    {l.lapNumber}
                  </span>
                  {sectorLabels.map((label, index) => {
                    const time = l.sectorTimes?.[index] ?? 0;
                    return (
                      <span key={label} className={`text-sm font-mono tabular-nums text-right ${eligible ? sectorColor(time, bestSectors[index]) : "text-app-text-secondary"}`}>
                        {time > 0 ? time.toFixed(3) : "—"}
                      </span>
                    );
                  })}
                  <span className={`text-base font-mono font-bold tabular-nums text-right ${timeColor}`}>{formatLapTime(l.lapTime)}</span>
                  <span className="text-xs text-app-text-dim font-mono tabular-nums text-right w-14">{delta == null ? "—" : isBest ? "PB" : `+${delta.toFixed(3)}`}</span>
                  <div className="flex items-center w-16 justify-end">
                    <Button
                      disabled={l.sessionId == null || !ready}
                      title={l.sessionId == null ? "Replay unavailable: session missing" : undefined}
                      onClick={() => void navigate({ to: `${gameRoute}/sessions/${l.sessionId}/replay/${l.id}` as never })}
                      variant="app-primary"
                      size="app-sm"
                      className="!px-1.5 !py-0.5"
                    >
                      {m.sessions_replay_lap()}
                    </Button>
                  </div>
                  {!ready && <div className="col-span-full"><ProcessingStatus processing={processing} loading={processingLoading} onRefresh={refreshProcessing} /></div>}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
