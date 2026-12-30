import type { InsightCategory, LapDetectorCoverage, LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types"
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";

const SEVERITY_COLOR: Record<string, string> = {
  info: "var(--app-text-dim)",
  warning: "var(--status-warning)",
  critical: "var(--status-danger)",
};
const SEVERITY_RANK: Record<LapInsight["severity"], number> = { critical: 3, warning: 2, info: 1 };

const CATEGORIES: readonly InsightCategory[] = ["driving", "tires", "suspension", "mechanical"];

function InsightRow({ insight, onJump }: { insight: LapInsight; onJump: (idx: number) => void }) {
  const [eventIdx, setEventIdx] = useState(0);
  const count = insight.frameIndices.length;
  const step = (by: number) => {
    const next = (eventIdx + by + count) % count;
    setEventIdx(next);
    onJump(insight.frameIndices[next]);
  };
  return (
    <li className="relative rounded-xl transition-colors hover:bg-app-card-raised">
      <Button type="button" variant="plain" size="content" onClick={() => onJump(insight.frameIndices[eventIdx])} className="w-full rounded-xl px-2.5 py-2 text-left">
        <span className="flex items-start gap-2.5">
          <span className="mt-1.5 size-2 shrink-0 rounded-full" style={{ backgroundColor: SEVERITY_COLOR[insight.severity] }} />
          <span className="min-w-0 flex-1">
            <span className={`block text-app-detail font-semibold text-app-text ${count > 1 ? "pr-24" : ""}`}>{insight.label}</span>
            <span className="block text-app-detail font-normal text-app-text-muted">{insight.detail}</span>
          </span>
        </span>
      </Button>
      {count > 1 && (
        <div className="absolute top-1.5 right-1 flex items-center gap-0.5">
          <Button type="button" variant="app-ghost" size="icon-xs" aria-label={m.insight_previous_event({ label: insight.label })} title={m.insight_previous_event({ label: insight.label })} onClick={() => step(-1)}>
            <ChevronLeft />
          </Button>
          <span className="min-w-9 text-center text-app-label text-app-text-muted tabular-nums">{eventIdx + 1}/{count}</span>
          <Button type="button" variant="app-ghost" size="icon-xs" aria-label={m.insight_next_event({ label: insight.label })} title={m.insight_next_event({ label: insight.label })} onClick={() => step(1)}>
            <ChevronRight />
          </Button>
        </div>
      )}
    </li>
  );
}

function DetectorChecks({ checks }: { checks: readonly LapDetectorCoverage[] }) {
  return (
    <details className="px-2.5 text-app-label text-app-text-muted">
      <summary className="cursor-pointer py-1">{m.insight_checks()} ({checks.length})</summary>
      <ul className="mt-1 space-y-1">
        {checks.map((check) => (
          <li key={check.id}>
            <span className="text-app-text">{check.label}</span>
            {" — "}
            {check.status === "finding" ? m.insight_check_finding() : check.status === "checked" ? m.insight_check_clear() : m.analyse_unavailable()}
            {check.reason && <span className="text-app-text-dim"> ({check.reason})</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** What stands out on the lap by area, areas with findings first and the most serious finding on top. */
export function InsightPanel({ insights, detectorCoverage, onJumpToFrame }: { insights: LapInsight[]; detectorCoverage: LapDetectorCoverage[]; onJumpToFrame: (frameIdx: number) => void }) {
  const labels: Record<InsightCategory, string> = {
    driving: m.insight_category_driving(), tires: m.label_tires(), suspension: m.insight_category_suspension(), mechanical: m.insight_category_mechanical(),
  };
  const groups = CATEGORIES.map((key) => ({
    key,
    items: insights.filter((insight) => insight.category === key).sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]),
    checks: detectorCoverage.filter((check) => check.category === key),
  })).sort((a, b) => Number(b.items.length > 0) - Number(a.items.length > 0));
  return (
    <div className="flex flex-col divide-y divide-app-border">
      {groups.map(({ key, items, checks }) => (
        <section key={key} className="py-3 first:pt-0 last:pb-0">
          <div className="flex items-baseline justify-between gap-3 px-2.5 pb-1">
            <h4 className="text-app-body font-semibold text-app-text">{labels[key]}</h4>
            <span className="text-app-detail text-app-text-muted tabular-nums">{items.length || m.insight_no_findings()}</span>
          </div>
          {items.length > 0 && (
            <ul>{items.map((insight) => <InsightRow key={insight.id} insight={insight} onJump={onJumpToFrame} />)}</ul>
          )}
          {checks.length > 0 && <DetectorChecks checks={checks} />}
        </section>
      ))}
    </div>
  );
}
