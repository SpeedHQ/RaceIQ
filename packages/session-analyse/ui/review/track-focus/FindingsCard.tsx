import { type ComponentProps, useState } from "react";
import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import { m } from "@raceiq/client-platform/messages";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import { IssuesList } from "./IssuesList";

type FindingsList = "issues" | "detector";

const INSIGHT_COLOR: Record<LapInsight["severity"], string> = {
  critical: "var(--status-danger)",
  warning: "var(--status-warning)",
  info: "var(--status-info)",
};

function countedLabel(label: string, count: number) {
  return <>{label}<span className="ml-1.5 tabular-nums text-app-text-muted">{count}</span></>;
}

function DetectorFindings({ insights }: { insights: LapInsight[] }) {
  if (insights.length === 0) return <p className="py-2 text-app-subtext text-app-text-muted">{m.insight_no_findings()}</p>;
  return (
    <ul className="divide-y divide-app-border">
      {insights.map((insight) => (
        <li key={insight.id} className="grid grid-cols-[0.5rem_minmax(0,1fr)] gap-2.5 px-2 py-2.5">
          <span aria-hidden="true" className="mt-1.5 size-2 rounded-full" style={{ background: INSIGHT_COLOR[insight.severity] }} />
          <div>
            <p className="text-app-subtext font-semibold text-app-text">{insight.label}</p>
            <p className="text-app-label text-app-text-muted">{insight.detail}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** What to look at on the lap: the driving and car issues, or what the detectors found. */
export function FindingsCard({ insights, className, ...issuesList }: ComponentProps<typeof IssuesList> & { insights: LapInsight[]; className: string }) {
  const [list, setList] = useState<FindingsList>("issues");
  return (
    <section aria-label={m.analyse_findings()} className={`flex min-w-0 flex-col gap-2.5 px-3.5 pt-3.5 ${className}`}>
      <div className="max-w-full shrink-0 self-start overflow-x-auto rounded-full">
        <ToggleGroup03
          ariaLabel={m.analyse_findings()}
          variant="pills"
          value={list}
          onValueChange={(next) => {
            if (next === "issues" || next === "detector") setList(next);
          }}
          options={[
            { value: "issues", label: countedLabel(m.review_issues(), issuesList.issues.length) },
            { value: "detector", label: countedLabel(m.analyse_detector_findings(), insights.length) },
          ]}
        />
      </div>
      <div className="max-h-[26rem] min-h-0 overflow-y-auto overscroll-contain pb-3.5 @5xl/workspace:max-h-none @5xl/workspace:flex-1">
        {list === "issues" ? <IssuesList {...issuesList} /> : <DetectorFindings insights={insights} />}
      </div>
    </section>
  );
}
