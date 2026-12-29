import { parseTestChanges } from "@raceiq/shared/racing/experiments/test-changes";
import type { TestChange } from "@raceiq/shared/racing/experiments/types";
import { m } from "@raceiq/client-platform/messages";
import type { ReviewExperiment } from "../../contracts/ui";
import type { FocusLapDetail } from "../useFocusLapDetail";
import { CardTitle, ReviewCard } from "./ReviewCard";
import { mergeIssues } from "./merge-issues";
import { IssuePill } from "./ReviewIssues";

function changeValue(change: Extract<TestChange, { kind: "setup" }>): string | undefined {
  return Number.isFinite(change.from) && Number.isFinite(change.to) ? `${change.from} → ${change.to}` : change.direction;
}

function Change({ change }: { change: TestChange }) {
  if (change.kind === "setup") {
    return (
      <li className="flex items-baseline justify-between gap-3" title={change.reason || undefined}>
        <span className="min-w-0 text-app-text-secondary">{change.component}</span>
        <b className="shrink-0 font-semibold tabular-nums text-app-text">{changeValue(change)}</b>
      </li>
    );
  }
  return (
    <li title={change.reason || undefined}>
      <span className="font-medium text-app-text">{[change.title, ...change.corners].join(" · ")}</span>
      {change.instruction && <p className="text-app-text-muted">{change.instruction}</p>}
    </li>
  );
}

function IssueList({ issues, onMark }: { issues: FocusLapDetail["issues"]; onMark: (fraction: number | null) => void }) {
  if (!issues) return <p className="text-app-subtext text-app-text-muted">{m.review_loading_issues()}</p>;
  if (issues.length === 0) return <p className="text-app-subtext text-app-text-muted">{m.review_no_issues_detected()}</p>;
  return <div className="-mx-1.5 flex flex-col">{mergeIssues(issues).map((issue) => <IssuePill key={`${issue.kind}-${issue.corner ?? ""}-${issue.distanceFrac}-${issue.detail}`} issue={issue} onHover={onMark} />)}</div>;
}

function Issues(props: Parameters<typeof IssueList>[0]) {
  return (
    <div className="grid gap-1">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-app-detail text-app-text-muted">{m.review_issues()}</h3>
        {!!props.issues?.length && <span className="text-app-detail tabular-nums text-app-text-muted">{props.issues.length}</span>}
      </div>
      <IssueList {...props} />
    </div>
  );
}

function Note({ title, text }: { title: string; text: string | null | undefined }) {
  if (!text) return null;
  return (
    <div className="min-w-0 rounded-[14px] bg-app-card-raised px-3.5 py-2.5">
      <h3 className="text-app-detail text-app-text-muted">{title}</h3>
      <p className="text-app-subtext whitespace-pre-wrap text-app-text">{text}</p>
    </div>
  );
}

export function ReviewChanges({ test, issues, onMark }: { test: ReviewExperiment | undefined; issues: FocusLapDetail["issues"]; onMark: (fraction: number | null) => void }) {
  const changes = parseTestChanges(test?.appliedChanges);
  return (
    <ReviewCard label={m.review_what_you_changed()} className="@min-[1000px]/workspace:max-h-[42%] @min-[1000px]/workspace:shrink-0">
      <CardTitle>{m.review_what_you_changed()}</CardTitle>
      <div role="region" tabIndex={0} aria-label={m.review_what_you_changed()} className="mt-1.5 flex min-h-0 flex-col gap-2.5 overflow-y-auto [scrollbar-width:thin] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent">
        {changes.length > 0
          ? <ul className="grid gap-1 text-app-subtext">{changes.map((change, index) => <Change key={index} change={change} />)}</ul>
          : <p className="text-app-subtext text-app-text-muted">{m.experiment_base_setup_no_changes()}</p>}
        <Issues issues={issues} onMark={onMark} />
        <Note title={m.review_driver_comment()} text={test?.driverComment} />
        <Note title={m.review_engineer_notes()} text={test?.notes} />
      </div>
    </ReviewCard>
  );
}
