import { headlineMetricForVersionKind, type VersionKind } from "@raceiq/shared/racing/experiments/focus";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { SECTOR_COLOR_VARS } from "@raceiq/scene-3d/colors";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { Badge } from "@raceiq/client-ui/badge";
import { Button } from "@raceiq/client-ui/button";

/** Overview skeleton shown when the session has no recorded lap yet — mirrors
 *  the real overview (toolbar + sector spine) with placeholder times/maps so the
 *  page reads as the review dashboard, not a bare empty message. */
/**
 * The headline read for THIS arm, judged on its own terms.
 *
 * A setup arm is meant to move outright pace, so best lap leads. A drill is
 * meant to make the driver repeatable — its win condition can be a tighter
 * spread at an unchanged best lap, which a best-lap headline scores as "no
 * change". Both numbers stay on screen either way; only which one leads
 * changes, so nothing is hidden from a driver who wants the other read.
 */
export function ArmHeadline({ kind, laps }: { kind: VersionKind; laps: LapMeta[] }) {
  const times = laps.map((l) => l.lapTime).filter((t) => t > 0);
  const best = times.length ? Math.min(...times) : null;
  // Spread, not standard deviation: with the 3–8 laps a stint actually
  // produces, "my worst lap was 0.4s off my best" is a number a driver can act
  // on, and σ over that few samples is noise wearing a statistic's clothes.
  const spread = times.length >= 2 ? Math.max(...times) - Math.min(...times) : null;
  const metric = headlineMetricForVersionKind(kind);

  const lead = metric === "consistency" ? { label: m.review_lap_time_spread(), value: spread != null ? `${spread.toFixed(3)}s` : "—" } : { label: m.review_best_lap(), value: best != null ? formatLapTime(best) : "—" };
  const secondary = metric === "consistency" ? { label: m.review_best_lap(), value: best != null ? formatLapTime(best) : "—" } : { label: m.review_spread(), value: spread != null ? `${spread.toFixed(3)}s` : "—" };

  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-app-border px-4 py-2.5">
      <Badge
        variant={kind === "drill" ? "warning" : "info"}
        className="review-kind-badge"
        data-review-kind={kind}
        title={kind === "drill" ? m.review_drill_judged_consistency() : m.review_setup_version_judged_best()}
      >
        {kind === "drill" ? m.review_driving_drill() : m.review_setup_version()}
      </Badge>
      <div>
        <div className="text-app-caption uppercase tracking-wider text-app-text-muted">{lead.label}</div>
        <div className="font-mono text-sm text-app-text tabular-nums">{lead.value}</div>
      </div>
      <div>
        <div className="text-app-caption uppercase tracking-wider text-app-text-muted">{secondary.label}</div>
        <div className="font-mono text-sm text-app-text-dim tabular-nums">{secondary.value}</div>
      </div>
      <div>
        <div className="text-app-caption uppercase tracking-wider text-app-text-muted">Valid laps</div>
        <div className="font-mono text-sm text-app-text-dim tabular-nums">{times.length}</div>
      </div>
    </div>
  );
}
export function ReviewTrackStats({
  stats,
  issueCount,
}: {
  stats: {
    consistency: number | undefined;
    sdS: number | undefined;
    bestS: number | undefined;
    meanS: number | undefined;
    degSlopeSPerLap: number | undefined;
  };
  issueCount: number;
}) {
  const cells = [
    { label: m.review_consistency(), value: stats.consistency != null ? stats.consistency.toFixed(0) : "—", unit: stats.consistency != null ? "%" : undefined },
    {
      label: m.review_lap_variation(),
      value: stats.sdS != null ? stats.sdS.toFixed(3) : "—",
      unit: stats.sdS != null ? "s" : undefined,
      title: m.review_typical_lap_difference(),
    },
    { label: m.review_best(), value: stats.bestS != null ? formatLapTime(stats.bestS) : "—" },
    { label: m.review_mean(), value: stats.meanS != null ? formatLapTime(stats.meanS) : "—" },
    {
      label: m.review_degradation(),
      value: stats.degSlopeSPerLap != null ? `${stats.degSlopeSPerLap >= 0 ? "+" : ""}${stats.degSlopeSPerLap.toFixed(3)}` : "—",
      unit: stats.degSlopeSPerLap != null ? "s/lap" : undefined,
    },
    { label: m.review_issues(), value: String(issueCount) },
  ];

  return (
    <div className="grid flex-none grid-cols-2 gap-3 @3xl/workspace:grid-cols-3 @5xl/workspace:grid-cols-6">
      {cells.map((cell) => (
        <div key={cell.label} className="min-w-0 rounded-lg border border-app-border bg-app-bg px-3 py-2.5" title={cell.title}>
          <div className="text-app-caption uppercase tracking-wider text-app-text-dim">{cell.label}</div>
          <div className="mt-1 text-base font-mono tabular-nums text-app-text">
            {cell.value}
            {cell.unit && <span className="ml-1 text-app-caption text-app-text-dim">{cell.unit}</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

export function ReviewOverviewSkeleton({ trackName, onBack }: { trackName?: string; onBack?: () => void }) {
  return (
    <div>
      {/* Toolbar — mirrors the real one; controls disabled with no lap loaded. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 border-b border-app-border">
        {onBack && (
          <Button variant="app-outline" size="app-sm" onClick={onBack}>
            {m.review_back_to_session()}
          </Button>
        )}
        <span className="text-app-compact font-semibold text-app-text-muted uppercase tracking-wider">{m.review_post_lap()}</span>
        <div className="bg-app-surface-alt border border-app-border rounded px-2 py-1 text-sm font-mono text-app-text-dim">{m.review_no_laps_yet()}</div>
        <div className="flex gap-1">
          {(["overview", "s1", "s2", "s3", "track"] as const).map((v) => (
            <span key={v} className={`px-2.5 py-1 text-xs rounded border ${v === "overview" ? "border-app-accent text-app-accent bg-app-accent/10" : "border-app-border text-app-text-dim"}`}>
              {v === "overview" ? m.review_overview() : v === "track" ? m.label_analyse() : m.review_sector({ sector: v.slice(1) })}
            </span>
          ))}
        </div>
        {trackName && <span className="ml-auto hidden text-xs text-app-text-muted @5xl/workspace:inline">{trackName}</span>}
      </div>

      {/* Sector spine — placeholder times + empty maps. */}
      <div className="border-b border-app-border">
        <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-app-border">
          <span className="text-app-compact font-semibold text-app-text-muted uppercase tracking-wider">{m.review_sectors()}</span>
        </div>
        <div className="grid grid-cols-1 @3xl/workspace:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className={`border-t border-app-border p-3 first:border-t-0 @3xl/workspace:border-t-0 ${i < 2 ? "border-app-border @3xl/workspace:border-r" : ""}`}>
              <div className="flex items-center gap-2">
                <span className="w-6 h-1 rounded" style={{ background: SECTOR_COLOR_VARS[i] }} />
                <span className="text-app-compact font-semibold text-app-text-muted uppercase tracking-wider">{m.review_sector({ sector: i + 1 })}</span>
              </div>
              <div className="text-xl font-mono tabular-nums text-app-text-dim mt-1.5">—</div>
              <div className="mt-2 aspect-video rounded border border-dashed border-app-border grid place-items-center text-xs text-app-text-dim">{m.review_no_telemetry()}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="px-4 py-6 text-sm text-app-text-dim">{m.review_empty_dashboard_hint()}</div>
    </div>
  );
}
