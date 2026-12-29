import { SECTOR_COLOR_VARS } from "@raceiq/scene-3d/colors";
import { groupIssuesBySector } from "./issue-groups";
import type { FocusLapDetail } from "./useFocusLapDetail";
import { IssuePill } from "./review/ReviewIssues";
import { m } from "@raceiq/client-platform/messages";

export function IssuesView({ detail: { issues, sectorCount, sectorTimes, telemetry } }: { detail: FocusLapDetail }) {
  const issueGroups = groupIssuesBySector(issues, sectorTimes, telemetry.length);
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
                {issueGroups.wholeLap.map((it) => <IssuePill key={`${it.kind}-${it.corner ?? ""}-${it.detail}`} issue={it} />)}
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
                    {issueGroups.bySector[i].map((it) => <IssuePill key={`${it.kind}-${it.corner ?? ""}-${it.detail}`} issue={it} />)}
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
