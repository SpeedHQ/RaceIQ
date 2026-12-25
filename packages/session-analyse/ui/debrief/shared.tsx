import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import type { SessionRecap } from "@raceiq/shared/racing/sessions/types";
import type { TuneIssue, TuneIssueSeverity } from "@raceiq/shared/racing/tuning/issues";
import type { ReactNode } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";

export type Sectors = NonNullable<SessionRecap["sectors"]>;

export interface Priority {
  insight: LapInsight;
  frame: number | undefined;
  fraction: number | null;
  corners: string[];
}

export const SECTOR_COLORS: Record<Sectors[number]["status"], string> = {
  record: "var(--lap-record)",
  "session-best": "var(--lap-pace-on-target)",
  lost: "var(--lap-pace-off-target)",
};

export const SEVERITY_COLORS: Record<TuneIssueSeverity, string> = {
  critical: "var(--status-danger)",
  warn: "var(--status-warning)",
  info: "var(--status-info)",
};

export const SEVERITY_RANK: Record<TuneIssueSeverity, number> = { critical: 2, warn: 1, info: 0 };

export function issueKey({ kind, distanceFrac, detail }: TuneIssue): string {
  return `${kind}|${distanceFrac}|${detail}`;
}

export const PANEL_CLASS = "flex min-w-0 flex-col rounded-lg border border-app-border";

export function PanelHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-app-border px-3 py-1.5">
      <h2 className="text-app-subtext font-semibold text-app-text">{title}</h2>
      {children}
    </div>
  );
}

export function SectionStatus({ isError, onRetry }: { isError: boolean; onRetry: () => void }) {
  if (!isError) return <p role="status" className="text-app-subtext text-app-text-muted">{m.review_loading()}</p>;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 text-app-subtext text-status-danger">
      {m.review_debrief_load_error()}
      <Button variant="app-outline" size="app-sm" onClick={onRetry}>{m.label_retry()}</Button>
    </div>
  );
}
