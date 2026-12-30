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
    <section className="m-4 rounded-app-card bg-app-card px-4 pt-4.5 pb-5 @4xl/workspace:px-5.5">
      <h2 className="mb-2 text-app-subtext font-semibold text-app-text">{m.review_detected_from_telemetry()}</h2>
      {!issues ? (
        <div className="text-app-subtext text-app-text-muted">{m.review_loading_issues()}</div>
      ) : issues.length === 0 ? (
        <div className="text-app-subtext text-app-text-muted">{m.review_no_issues_detected()}</div>
      ) : (
        <>
          {issueGroups.wholeLap.length > 0 && (
            <div className="pb-3">
              <div className="mb-1 text-app-label text-app-text-muted">{m.review_whole_lap()}</div>
              <div className="flex flex-col gap-1">
                {pills(issueGroups.wholeLap)}
              </div>
            </div>
          )}
          <div className="grid grid-cols-1 gap-3.5 @3xl/workspace:auto-cols-fr @3xl/workspace:grid-flow-col">
            {Array.from({ length: sectorCount }, (_, i) => `S${i + 1}`).map((label, i) => (
              <div key={label} className="min-w-0 rounded-2xl bg-app-card-raised px-3 py-3">
                <div className="mb-1.5 flex items-center gap-1.5">
                  <span className="w-3 h-1 rounded" style={{ background: SECTOR_COLOR_VARS[i % SECTOR_COLOR_VARS.length] }} />
                  <span className="text-app-label font-semibold text-app-text">{m.review_sector({ sector: i + 1 })}</span>
                </div>
                {issueGroups.bySector[i].length === 0 ? <div className="text-app-label text-app-text-muted">{m.review_no_issues()}</div> : (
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
    </section>
  );
}
