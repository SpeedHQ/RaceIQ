import { SECTOR_COLOR_VARS } from "@raceiq/scene-3d/colors";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";

/** Overview skeleton shown when the session has no recorded lap yet — mirrors
 *  the real overview (toolbar + sector spine) with placeholder times/maps so the
 *  page reads as the review dashboard, not a bare empty message. */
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
