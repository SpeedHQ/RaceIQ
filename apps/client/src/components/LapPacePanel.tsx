import { Badge } from "@raceiq/client-ui/badge";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import type { LiveFastestLap, LiveLapPace } from "@raceiq/shared/telemetry/live/gap-trend";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";

const EM_DASH = "—";

function lapCell(seconds: number | null | undefined): string {
  return seconds === null || seconds === undefined ? EM_DASH : formatLapTime(seconds);
}

function DeltaCell({ deltaS, testId }: { deltaS: number | null | undefined; testId: string }) {
  if (deltaS === null || deltaS === undefined) return <span data-testid={testId} className="text-app-text-dim">{EM_DASH}</span>;
  const tone = deltaS < 0 ? "text-status-success" : deltaS > 0 ? "text-status-danger" : "text-app-text-secondary";
  const sign = deltaS > 0 ? "+" : deltaS < 0 ? "−" : "";
  return <span data-testid={testId} className={tone}>{`${sign}${Math.abs(deltaS).toFixed(3)}`}</span>;
}

function PaceRow({ id, label, pace, showDeltas }: { id: string; label: string; pace: LiveLapPace | null | undefined; showDeltas: boolean }) {
  return (
    <>
      <div data-testid={`lap-pace-${id}-label`} className="text-xs text-app-text-secondary">{label}</div>
      <div data-testid={`lap-pace-${id}-last`}>{lapCell(pace?.lastLapS)}</div>
      <div data-testid={`lap-pace-${id}-best`}>{lapCell(pace?.bestLapS)}</div>
      {showDeltas ? <DeltaCell deltaS={pace?.lastLapDeltaS} testId={`lap-pace-${id}-last-delta`} /> : <span className="text-app-text-dim">{EM_DASH}</span>}
      {showDeltas ? <DeltaCell deltaS={pace?.bestLapDeltaS} testId={`lap-pace-${id}-best-delta`} /> : <span className="text-app-text-dim">{EM_DASH}</span>}
    </>
  );
}

function fastestLapHolder(fastest: LiveFastestLap): string {
  if (fastest.isPlayer) return m.lap_pace_you();
  return fastest.name ?? (fastest.carId === null ? m.lap_pace_unknown_driver() : `#${fastest.carId}`);
}

export function LapPacePanel() {
  const gapTrend = useTelemetryStore((s) => s.telemetryFrame?.context.gapTrend ?? null);
  const playerPace = gapTrend?.playerPace ?? null;
  const aheadPace = gapTrend?.ahead?.pace ?? null;
  const behindPace = gapTrend?.behind?.pace ?? null;
  const fastest = gapTrend?.fastestLap ?? null;
  if (!playerPace && !aheadPace && !behindPace && !fastest) return null;

  const derived = [playerPace, aheadPace, behindPace, fastest].some((entry) => entry?.source === "derived");

  return (
    <section data-testid="lap-pace-panel" className="border-b border-app-border p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold text-app-text-muted uppercase tracking-wider">{m.lap_pace_title()}</h2>
        {derived && <Badge data-testid="lap-pace-derived-badge" variant="info" size="compact">{m.lap_pace_timed_by_raceiq()}</Badge>}
      </div>
      <div className="grid grid-cols-[auto_1fr_1fr_1fr_1fr] items-baseline gap-x-3 gap-y-1 font-mono text-sm tabular-nums text-app-text">
        <span />
        <span className="text-app-caption text-app-text-muted uppercase tracking-wider">{m.label_last()}</span>
        <span className="text-app-caption text-app-text-muted uppercase tracking-wider">{m.label_best()}</span>
        <span className="text-app-caption text-app-text-muted uppercase tracking-wider">{m.lap_pace_delta_last()}</span>
        <span className="text-app-caption text-app-text-muted uppercase tracking-wider">{m.lap_pace_delta_best()}</span>
        <PaceRow id="ahead" label={m.lap_pace_ahead()} pace={aheadPace} showDeltas />
        <PaceRow id="player" label={m.lap_pace_you()} pace={playerPace} showDeltas={false} />
        <PaceRow id="behind" label={m.lap_pace_behind()} pace={behindPace} showDeltas />
      </div>
      <div data-testid="lap-pace-fastest" className="mt-2 flex items-baseline justify-between gap-2 border-t border-app-border pt-2">
        <span className="text-xs text-app-text-secondary">{fastest?.scope === "class" ? m.lap_pace_fastest_class() : m.lap_pace_fastest_overall()}</span>
        <span className="flex items-baseline gap-2 font-mono text-sm tabular-nums text-app-text">
          <span data-testid="lap-pace-fastest-time">{lapCell(fastest?.lapS)}</span>
          <span data-testid="lap-pace-fastest-holder" className="font-sans text-xs text-app-text-secondary">{fastest ? fastestLapHolder(fastest) : EM_DASH}</span>
        </span>
      </div>
    </section>
  );
}
