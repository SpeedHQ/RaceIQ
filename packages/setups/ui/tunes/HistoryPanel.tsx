import { FocusTimeline } from "./FocusTimeline";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import type { ExperimentActionRow } from "../../contracts";
import { m } from "@raceiq/client-platform/messages";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { useExperimentHistory, useUndo } from "../queries/experiment-history";
import { useExperimentVersions } from "../queries/experiments";
import { PRIMARY_PILL } from "../tune/browser/styles";
/**
 * History panel (design Phase 9) — session-scoped, newest-first action log
 * with a single top-level Undo button that reverses exactly the newest
 * not-yet-undone action (idempotent: once everything's undone, the button
 * disables). Already-undone rows render struck-through so the log stays a
 * full audit trail rather than disappearing entries.
 */
export function HistoryPanel({ sessionId, onClose }: { sessionId: number; onClose: () => void }) {
  const { data: actions = [], isLoading } = useExperimentHistory(sessionId);
  // Version labels so the timeline can say WHERE a focus era began.
  const { data: versions = [] } = useExperimentVersions(sessionId);
  const undo = useUndo();
  const nextPending = actions.find((a) => !a.undone);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="md" showCloseButton={false} overlayClassName="bg-app-bg/60" layout="scrollable">
        <DialogHeader>
          <DialogTitle className="text-app-heading font-medium text-app-text">{m.tunes_history()}</DialogTitle>
        </DialogHeader>

        <div className="flex items-center justify-between gap-2">
          <p className="text-app-detail text-app-text-muted">{nextPending ? m.tunes_undo_reverses({ action: describeAction(nextPending) }) : m.tunes_nothing_to_undo()}</p>
          <button type="button" className={PRIMARY_PILL} onClick={() => undo.mutate({ sessionId })} disabled={!nextPending || undo.isPending}>
            {undo.isPending ? m.tunes_undoing() : m.tunes_undo_last()}
          </button>
        </div>

        <div className="rounded-2xl bg-app-card-raised p-3.5">
          <div className="text-app-detail text-app-text-muted mb-1.5">{m.tunes_focus()}</div>
          <FocusTimeline experimentId={sessionId} versions={versions} />
        </div>

        {undo.data?.warning && <div className="text-app-detail text-status-warning">{undo.data.warning}</div>}
        {undo.isError && <div className="text-app-detail text-status-danger">{(undo.error as Error)?.message ?? m.tunes_undo_failed()}</div>}

        <div className="min-h-[120px] max-h-[45vh] overflow-y-auto rounded-2xl bg-app-card-raised">
          {isLoading ? (
            <div className="p-3 text-app-detail text-app-text-muted">{m.common_loading()}</div>
          ) : actions.length === 0 ? (
            <div className="p-3 text-app-detail text-app-text-muted">{m.tunes_no_actions_recorded()}</div>
          ) : (
            <ul className="divide-y divide-app-border">
              {actions.map((a) => (
                <li key={a.id} className={`px-3 py-2 text-app-detail flex items-center justify-between gap-2 ${a.undone ? "opacity-40 line-through" : ""}`}>
                  <span className="text-app-text">{describeAction(a)}</span>
                  <span className="text-app-text-muted shrink-0">{parseUtcTimestamp(a.createdAt).toLocaleTimeString()}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function describeAction(a: ExperimentActionRow): string {
  const labels: Record<string, string> = {
    "apply-changes": m.tunes_action_applied_changes(),
    branch: m.tunes_action_branched_version(),
    "add-base": m.tunes_action_added_base(),
    "import-laps": m.tunes_action_imported_laps(),
    "set-head": m.tunes_action_switched_head(),
    delete: m.tunes_action_deleted_version(),
    restore: m.tunes_action_restored_version(),
    "rename-note": m.tunes_action_edited_details(),
    "set-lap-excluded": m.tunes_action_toggled_lap_exclusion(),
  };
  return labels[a.kind] ?? a.kind;
}
