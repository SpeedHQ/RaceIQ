import { m } from "@raceiq/client-platform/messages";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { useDeletedExperimentVersions, useRestoreVersion } from "../../queries/experiment-history";
import { CARD_PILL } from "../../tune/browser/styles";

/** Deleted versions. Restoring a branch brings back everything that was deleted with it. */
export function TrashDialog({ experimentId, onClose }: { experimentId: number; onClose: () => void }) {
  const { data: deleted = [], isLoading, isError } = useDeletedExperimentVersions(experimentId, true);
  const restore = useRestoreVersion();
  const deletedIds = new Set(deleted.map((version) => version.id));
  const roots = deleted.filter((version) => version.parentVersionId == null || !deletedIds.has(version.parentVersionId));
  const notice = isLoading ? m.common_loading() : roots.length === 0 && !isError ? m.experiment_trash_empty() : null;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent layout="scrollable">
        <DialogHeader className="pr-8">
          <DialogTitle className="text-app-heading font-medium">{m.experiment_deleted_branches()}</DialogTitle>
        </DialogHeader>
        {isError && <p role="alert" className="text-app-detail text-status-danger">{m.experiment_deleted_branches_load_error()}</p>}
        {notice && <p className="text-app-detail text-app-text-muted">{notice}</p>}
        <ul className="grid gap-2">
          {roots.map((version) => (
            <li key={version.id} className="flex items-center justify-between gap-3 rounded-2xl bg-app-card px-3.5 py-2.5">
              <span className="min-w-0 truncate font-medium" title={version.label}>{version.label}</span>
              <button type="button" className={CARD_PILL} disabled={restore.isPending} aria-label={m.experiment_restore_version({ label: version.label })} onClick={() => restore.mutate({ sessionId: experimentId, versionId: version.id })}>
                {m.common_restore()}
              </button>
            </li>
          ))}
        </ul>
        {restore.error && <p role="alert" className="text-app-detail text-status-danger">{restore.error.message}</p>}
      </DialogContent>
    </Dialog>
  );
}
