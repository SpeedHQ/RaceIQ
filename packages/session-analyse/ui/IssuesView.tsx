import { SECTOR_COLOR_VARS } from "@raceiq/scene-3d/colors";
import { groupIssuesBySector } from "./issue-groups";
import type { FocusLapDetail } from "./useFocusLapDetail";
import { IssuePill } from "./review/ReviewIssues";
import { m } from "@raceiq/client-platform/messages";

export function IssuesView({ detail: { issues, sectorCount, sectorTimes, telemetry } }: { detail: FocusLapDetail }) {
  const issueGroups = groupIssuesBySector(issues, sectorTimes, telemetry.length);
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
                {issueGroups.wholeLap.map((it) => <IssuePill key={`${it.kind}-${it.corner ?? ""}-${it.detail}`} issue={it} />)}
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
                    {issueGroups.bySector[i].map((it) => <IssuePill key={`${it.kind}-${it.corner ?? ""}-${it.detail}`} issue={it} />)}
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
