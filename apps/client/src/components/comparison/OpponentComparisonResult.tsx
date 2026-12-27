import { EMPTY_VALUE, formatSignedSeconds } from "@raceiq/shared/core/delta-format";
import type { OpponentLapCatalog, OpponentLapComparison, OpponentLapSummary } from "@raceiq/lap-replay-contracts";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { type ReactNode, useState } from "react";
import { Button } from "@raceiq/client-ui/button";
import { exportLapsZip } from "@raceiq/client-platform/media/lap-export";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";

function resolved(value: { state: string; value: number | null } | undefined) {
  return value?.state === "ok" && typeof value.value === "number" && Number.isFinite(value.value) ? value.value : null;
}
function deltaColor(value: number | null) {
  return value == null || value === 0 ? undefined : { color: value < 0 ? "var(--delta-gain)" : "var(--delta-loss)" };
}

/** Owned by the panel, so an export's progress and error outlive a refresh that hides the result. */
export function useOpponentExport() {
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async (request: Parameters<typeof exportLapsZip>[0]) => {
    setError(null);
    setExporting(true);
    try {
      await exportLapsZip(request);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setExporting(false); }
  };
  return { exporting, error, start };
}

function validityText(validity: OpponentLapSummary["validity"]) {
  if (validity === "valid") return m.sessions_cleanup_valid();
  return validity === "invalid" ? m.sessions_cleanup_invalid() : m.common_unknown();
}
function ResultHeader({ summary }: { summary: OpponentLapSummary }) {
  return <header className="mb-4 flex flex-wrap items-baseline justify-between gap-2 border-b border-app-border pb-3">
    <h2 className="text-app-subtext font-semibold">{summary.driverName ?? m.compare_reference_opponents()} · {summary.carName ?? m.compare_car_fallback()}</h2>
    <span className="text-app-caption text-app-text-secondary">{m.compare_lap_label()} {summary.lapNumber ?? EMPTY_VALUE} · {summary.coverage === "complete" ? m.compare_opponent_coverage_complete() : m.compare_opponent_coverage_partial()} · {validityText(summary.validity)}</span>
  </header>;
}

function LapTimes({ summary, comparison, playerLap }: { summary: OpponentLapSummary; comparison: OpponentLapComparison | undefined; playerLap: LapMeta | null }) {
  const delta = resolved(comparison?.lapDeltaSeconds);
  const opponentTime = resolved(summary.lapTime);
  return <dl className="mt-3 grid grid-cols-1 gap-3 @md/workspace:grid-cols-3">
    <div><dt className="text-app-caption text-app-text-muted">{m.compare_lap_a()}</dt><dd className="tabular-nums">{playerLap ? formatLapTime(playerLap.lapTime) : EMPTY_VALUE}</dd></div>
    <div><dt className="text-app-caption text-app-text-muted">{m.compare_opponent_lap()}</dt><dd className="tabular-nums">{opponentTime === null ? EMPTY_VALUE : formatLapTime(opponentTime)}</dd></div>
    <div><dt className="text-app-caption text-app-text-muted">{m.compare_time_delta()}</dt><dd className="tabular-nums" style={deltaColor(delta)}>{formatSignedSeconds(delta)}</dd></div>
  </dl>;
}

function SectorDeltas({ sectors }: { sectors: OpponentLapComparison["sectorDeltas"] }) {
  return <section className="mt-4" aria-label={m.compare_overview_title()}>
    <h3 className="mb-2 text-app-caption font-semibold text-app-text-muted">{m.compare_overview_title()}</h3>
    <ul className="grid grid-cols-1 gap-2 @md/workspace:grid-cols-2">
      {sectors.map((sector) => {
        const value = resolved(sector.deltaSeconds);
        const sectorNumber = sector.semanticId.match(/\.s(\d+)$/)?.[1];
        return <li key={sector.semanticId} data-semantic-id={sector.semanticId} className="flex justify-between gap-3 rounded border border-app-border px-3 py-2">
          <span>{sectorNumber ? m.tunes_sector_title({ number: sectorNumber }) : sector.semanticId}</span><span className="tabular-nums" style={deltaColor(value)}>{formatSignedSeconds(value)}</span>
        </li>;
      })}
    </ul>
  </section>;
}

function LimitReasons({ summary }: { summary: OpponentLapSummary }) {
  if (summary.reasons.length === 0) return null;
  const reasons: Record<OpponentLapSummary["reasons"][number], string> = {
    "partial-lap": m.compare_opponent_coverage_partial(),
    "invalid-lap": m.sessions_cleanup_invalid(),
    "unknown-validity": `${m.driver_validity()}: ${m.common_unknown()}`,
    "restricted-channels": m.compare_opponent_restricted_channels(),
    "missing-timing": `${m.label_lap_time()}: ${m.analyse_unavailable()}`,
    "missing-distance": m.compare_telemetry_unavailable(),
    "missing-position": m.spectate_pose_unavailable(),
    "no-comparable-data": m.compare_telemetry_unavailable(),
  };
  return <p className="mt-3 text-app-caption text-app-text-muted">{[...new Set(summary.reasons.map((reason) => reasons[reason]))].join(" · ")}</p>;
}

export function OpponentComparisonResult({ summary, comparison, playerLap, selectionValid, sourceRevision, lapExport, replay }: {
  summary: OpponentLapSummary;
  comparison: OpponentLapComparison | undefined;
  playerLap: LapMeta | null;
  selectionValid: boolean;
  sourceRevision: OpponentLapCatalog["sourceRevision"];
  lapExport: ReturnType<typeof useOpponentExport>;
  replay: ReactNode;
}) {
  return <section className="min-h-48 p-4" data-testid="opponent-comparison" data-opponent-state="ready" data-mode={comparison?.mode ?? summary.mode}>
    <ResultHeader summary={summary} />
    <LapTimes summary={summary} comparison={comparison} playerLap={playerLap} />
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <Button type="button" variant="app-outline" size="app-sm"
        disabled={lapExport.exporting || !playerLap || !selectionValid}
        onClick={async () => {
          if (!playerLap || !selectionValid) return;
          await lapExport.start({ lapIds: [playerLap.id], opponent: { opponentLapId: summary.opponentLapId, sourceRevision } });
        }}>{lapExport.exporting ? m.analyse_exporting() : m.label_export()}</Button>
      {lapExport.error && <p role="alert" className="text-app-caption text-status-danger">{lapExport.error}</p>}
    </div>
    {comparison?.sectorDeltas.length ? <SectorDeltas sectors={comparison.sectorDeltas} /> : null}
    {replay}
    <LimitReasons summary={summary} />
  </section>;
}
