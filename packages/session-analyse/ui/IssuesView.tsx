import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import { SECTOR_COLOR_VARS } from "@raceiq/scene-3d/colors";
import { groupIssuesBySector } from "./issue-groups";
import type { PreviewChange } from "./causes/CauseTree";
import { IssueCauses, UnmeasurableSymptoms } from "./causes/IssueCauses";
import type { FocusLapDetail } from "./useFocusLapDetail";
import { IssuePill } from "./review/ReviewIssues";
import { m } from "@raceiq/client-platform/messages";

interface IssuesViewProps {
  detail: Pick<FocusLapDetail, "gameId" | "lapId" | "issues" | "sectorCount" | "sectorTimes" | "telemetry">;
  onPreviewChange?: (change: PreviewChange) => void;
}

export function IssuesView({ detail: { gameId, lapId, issues, sectorCount, sectorTimes, telemetry }, onPreviewChange }: IssuesViewProps) {
  const issueGroups = groupIssuesBySector(issues, sectorTimes, telemetry.length);
  const pills = (group: readonly TuneIssue[]) => lapId != null && group.map((issue) => (
    <IssueCauses key={`${issue.kind}-${issue.corner ?? ""}-${issue.detail}`} issue={issue} lapId={lapId} gameId={gameId} onPreviewChange={onPreviewChange}>
      <IssuePill issue={issue} />
    </IssueCauses>
  ));
  return (
    <div className="border-b border-app-border">
      <div className="px-4 pt-3 pb-1 text-app-compact font-semibold text-app-text-muted uppercase tracking-wider">{m.review_detected_from_telemetry()}</div>
      {!issues ? (
        <div className="px-4 pb-3 text-xs text-app-text-dim">{m.review_loading_issues()}</div>
      ) : issues.length === 0 ? (
        <div className="px-4 pb-3 text-xs text-app-text-dim">{m.review_no_issues_detected()}</div>
      ) : (
        <>
          {issueGroups.wholeLap.length > 0 && (
            <div className="px-4 pb-2">
              <div className="text-app-caption text-app-text-dim uppercase tracking-wider mb-1">{m.review_whole_lap()}</div>
              <div className="flex flex-col gap-1">
                {pills(issueGroups.wholeLap)}
              </div>
            </div>
          )}
          <div className="grid grid-cols-1 @3xl/workspace:auto-cols-fr @3xl/workspace:grid-flow-col">
            {Array.from({ length: sectorCount }, (_, i) => `S${i + 1}`).map((label, i) => (
              <div key={label} className={`border-t border-app-border px-3 py-2 @3xl/workspace:border-t-0 ${i < sectorCount - 1 ? "border-app-border @3xl/workspace:border-r" : ""}`}>
                <div className="sticky top-0 z-10 flex items-center gap-1.5 mb-1.5 bg-app-bg">
                  <span className="w-3 h-1 rounded" style={{ background: SECTOR_COLOR_VARS[i % SECTOR_COLOR_VARS.length] }} />
                  <span className="text-app-caption text-app-text-muted uppercase tracking-wider">{m.review_sector({ sector: i + 1 })}</span>
                </div>
                {issueGroups.bySector[i].length === 0 ? <div className="text-app-compact text-app-text-dim">{m.review_no_issues()}</div> : (
                  <div className="flex flex-col gap-1.5">
                    {pills(issueGroups.bySector[i])}
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      {issues && lapId != null && <UnmeasurableSymptoms lapId={lapId} issueCount={issues.length} className="px-4 pb-3" />}
    </div>
  );
}
