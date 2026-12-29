import type { GameId } from "@raceiq/shared/games/ids";
import type { TuneIssue, TuneIssueKind } from "@raceiq/shared/racing/tuning/issues";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cornerLabelsAt } from "../debrief-model";
import { groupIssuesBySector } from "../issue-groups";
import { IssueCauses, UnmeasurableSymptoms } from "../causes/IssueCauses";
import type { FocusLapDetail } from "../useFocusLapDetail";
import { issueKey, PANEL_CLASS, PanelHeader, type Priority, SECTOR_COLORS, SectionStatus, SEVERITY_COLORS, SEVERITY_RANK } from "./shared";
import { m } from "@raceiq/client-platform/messages";
import { getGameRoute } from "@raceiq/client-platform/stores/game";
import { Button } from "@raceiq/client-ui/button";

function groupBy<K, T>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

interface Linking {
  activeFraction: number | null;
  onHover: (fraction: number | null) => void;
}

interface FindingsPanelProps extends Linking {
  /** Priority list, or the status standing in for it. */
  workOnNext: ReactNode;
  detail: FocusLapDetail;
  corners: Parameters<typeof cornerLabelsAt>[0] | undefined;
  /** Set when the issues come from a different lap than the priorities. */
  issuesLap: number | null;
  pinnedIssue: TuneIssue | undefined;
  onTogglePin: (issue: TuneIssue) => void;
  className: string;
}

export function FindingsPanel({ workOnNext, detail, corners, issuesLap, activeFraction, pinnedIssue, onHover, onTogglePin, className }: FindingsPanelProps) {
  const { issues, issuesQuery } = detail;
  return (
    <div className={`${PANEL_CLASS} ${className}`}>
      <div className="min-h-0 flex-1 @4xl/workspace:overflow-y-auto">
        <section aria-label={m.review_debrief_work_on_next()}>
          <PanelHeader title={m.review_debrief_work_on_next()}>
            <span className="text-app-compact text-app-text-muted">{m.review_debrief_work_on_next_hint()}</span>
          </PanelHeader>
          <div className="px-3">{workOnNext}</div>
        </section>
        <section aria-label={m.review_issues()} data-testid="debrief-issues" className="border-t border-app-border">
          <PanelHeader title={m.review_issues()}>
            <span className="flex gap-2 text-app-compact text-app-text-muted">
              {issuesLap != null && <span>{m.analyse_lap_number({ lap: issuesLap })}</span>}
              {issues && <span className="font-mono tabular-nums">{issues.length}</span>}
            </span>
          </PanelHeader>
          {!issues && issuesQuery.isError ? (
            <div className="px-3 py-2"><SectionStatus isError onRetry={() => void issuesQuery.refetch()} /></div>
          ) : !issues ? (
            <p role="status" className="px-3 py-2 text-app-subtext text-app-text-muted">{m.review_loading_issues()}</p>
          ) : issues.length === 0 ? (
            <p className="px-3 py-2 text-app-subtext text-app-text-muted">{m.review_no_issues_detected()}</p>
          ) : (
            <IssueGroups detail={detail} corners={corners} activeFraction={activeFraction} pinnedIssue={pinnedIssue} onHover={onHover} onTogglePin={onTogglePin} />
          )}
          {issues && detail.lapId != null && <UnmeasurableSymptoms lapId={detail.lapId} issueCount={issues.length} className="border-t border-app-border px-3 py-2" />}
        </section>
      </div>
    </div>
  );
}

function IssueGroups({ detail: { gameId, lapId, issues, sectorTimes, telemetry }, corners, activeFraction, pinnedIssue, onHover, onTogglePin }: Linking & Pick<FindingsPanelProps, "detail" | "corners" | "pinnedIssue" | "onTogglePin">) {
  const kindLabels: Record<TuneIssueKind, () => string> = {
    understeer: m.dynamics_state_understeer,
    oversteer: m.dynamics_state_oversteer,
    "brake-lockup": m.review_issue_brake_lockup,
    bottoming: m.review_issue_bottoming,
    "tyre-pressure": m.review_issue_tyre_pressure,
    "tyre-temp": m.review_issue_tyre_temp,
    wheelspin: m.review_issue_wheelspin,
    "energy-shortfall": m.review_issue_energy_shortfall,
  };
  const sectorOf = new Map(groupIssuesBySector(issues, sectorTimes, telemetry.length).bySector.flatMap((sector, index) => sector.map((issue) => [issue, `S${index + 1}`] as const)));
  const groups = groupBy(issues ?? [], (issue) => issue.kind);
  if (lapId == null) return null;
  return (
    <ul className="divide-y divide-app-border">
      {[...groups].map(([kind, group]) => {
        const worst = group.reduce((a, b) => (SEVERITY_RANK[b.severity] > SEVERITY_RANK[a.severity] ? b : a));
        const located = group.filter((issue): issue is TuneIssue & { distanceFrac: number } => issue.distanceFrac != null).sort((a, b) => a.distanceFrac - b.distanceFrac);
        return (
          <li key={kind} className="flex items-start gap-2 px-3 py-2">
            <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full" style={{ backgroundColor: SEVERITY_COLORS[worst.severity] }} />
            <div className="min-w-0 flex-1">
              <div className="text-app-subtext font-medium text-app-text">{kindLabels[kind]()}</div>
              {located.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {located.map((issue) => {
                    const fraction = issue.distanceFrac;
                    const place = issue.corner ?? cornerLabelsAt(corners ?? [], [fraction])[0] ?? sectorOf.get(issue);
                    return (
                      <Button key={issueKey(issue)} variant="app-outline" size="app-sm" aria-label={`${place}: ${issue.detail}`} title={issue.detail} aria-pressed={pinnedIssue === issue} className={`!text-app-compact ${activeFraction === fraction ? "!border-app-accent !text-app-accent" : ""}`} onPointerEnter={() => onHover(fraction)} onPointerLeave={() => onHover(null)} onFocus={() => onHover(fraction)} onBlur={() => onHover(null)} onClick={() => onTogglePin(issue)}>
                        {place}
                      </Button>
                    );
                  })}
                </div>
              )}
              {group.filter((issue) => issue.distanceFrac == null || (issue === pinnedIssue && issue.symptomId)).map((issue) => (
                <IssueCauses key={`${issue.corner ?? ""}-${issue.detail}`} issue={issue} lapId={lapId} gameId={gameId}>
                  <div className="mt-1 text-app-detail text-app-text-muted">
                    {issue.corner && !issue.detail.startsWith(issue.corner) ? `${issue.corner} · ${issue.detail}` : issue.detail}
                  </div>
                </IssueCauses>
              ))}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function PriorityList({ gameId, sessionId, lapId, priorities, analysePath, activeFraction, onHover }: Linking & { gameId: GameId; sessionId: number; lapId: number; priorities: Priority[]; analysePath: string }) {
  if (priorities.length === 0) {
    return (
      <div className="flex flex-wrap items-center gap-3 py-2 text-app-subtext text-app-text-muted">
        {m.review_debrief_no_findings()}
        <Link to={analysePath as never} search={true as never} className="text-app-accent hover:underline focus-visible:outline-2 focus-visible:outline-app-accent">{m.review_debrief_open_analyse()}</Link>
      </div>
    );
  }
  return (
    <ol data-testid="debrief-priorities" className="divide-y divide-app-border">
      {priorities.map(({ insight, frame, fraction, corners }, index) => (
        <li key={insight.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2 py-2" onPointerEnter={() => onHover(fraction)} onPointerLeave={() => onHover(null)} onFocus={() => onHover(fraction)} onBlur={() => onHover(null)}>
          <span className={`flex size-6 items-center justify-center rounded-full border font-mono text-app-compact ${fraction != null && fraction === activeFraction ? "border-app-accent text-app-accent" : "border-app-border text-app-text-muted"}`}>{index + 1}</span>
          <div className="min-w-0">
            <div className="text-app-subtext font-semibold text-app-text">{insight.label}</div>
            <div className="text-app-detail text-app-text-muted">{corners.length > 0 && `${corners.slice(0, 3).join(", ")}${corners.length > 3 ? "…" : ""} · `}{insight.detail}</div>
          </div>
          <div className="flex flex-col items-end gap-0.5">
            {insight.timeLossS ? <span className="font-mono text-app-detail tabular-nums" style={{ color: SECTOR_COLORS.lost }}>{insight.timeLossS.toFixed(2)} s</span> : null}
            <Link
              to={`${getGameRoute(gameId)}/sessions/${sessionId}/replay/${lapId}` as never}
              search={{ cursor: frame } as never}
              aria-label={`${m.review_debrief_view_lap()}: ${insight.label}`}
              className="whitespace-nowrap text-app-detail text-app-accent hover:underline focus-visible:outline-2 focus-visible:outline-app-accent"
            >
              {m.review_debrief_view_lap()} →
            </Link>
          </div>
        </li>
      ))}
    </ol>
  );
}
