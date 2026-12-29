import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { fetchTuneUsage } from "../../rpc";
import { DANGER_PILL } from "./styles";
import type { TuneRow } from "./types";

/** Deletes one of your setups after showing where it is used. */
export function DeleteSetupButton({ row, onDelete }: { row: TuneRow; onDelete: (row: TuneRow) => Promise<void> }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const { data: usage, isFetching: usageLoading, error: usageError } = useQuery({
    queryKey: ["tune-usage", row.dbId],
    queryFn: () => fetchTuneUsage(row.dbId!),
    enabled: confirmDelete && row.dbId != null && !isDeleting,
    staleTime: 0,
    retry: false,
  });

  return (
    <>
      <button type="button" className={DANGER_PILL} onClick={() => { setDeleteError(null); setConfirmDelete(true); }} disabled={row.dbId == null}>
        {m.common_delete()}
      </button>
      <Dialog open={confirmDelete} onOpenChange={(open) => { if (!open && !isDeleting) setConfirmDelete(false); }}>
        <DialogContent size="md" overlayClassName="bg-app-bg/60">
          <DialogHeader><DialogTitle>{m.tunebrowserrow_delete_title()}</DialogTitle><DialogDescription>{m.tunebrowserrow_delete_description({ name: row.name })}</DialogDescription></DialogHeader>
          {usageLoading && <p>{m.tunebrowserrow_usage_loading()}</p>}
          {usageError && <p role="alert" className="text-status-danger">{m.tunebrowserrow_usage_error()}</p>}
          {usage && (usage.sessions.length || usage.assignments.length) > 0 ? <div className="max-h-64 space-y-3 overflow-y-auto text-sm">
            <p>{m.tunebrowserrow_in_use_warning()}</p>
            {usage.sessions.map((session) => <div key={session.sessionId}>
              <p>{m.tunebrowserrow_session({ id: String(session.sessionId), date: parseUtcTimestamp(session.createdAt).toLocaleString(getLocale()) })}</p>
              <p className="text-app-text-muted">{m.tunebrowserrow_laps({ laps: session.laps.map((lap) => lap.lapNumber).join(", ") || "—" })}</p>
            </div>)}
            {usage.assignments.length > 0 && <p>{m.tunebrowserrow_assignments({ count: String(usage.assignments.length) })}</p>}
          </div> : usage && <p className="text-sm text-app-text-muted">{m.tunebrowserrow_unlinked_warning()}</p>}
          {deleteError && <p role="alert" className="text-status-danger">{deleteError}</p>}
          <DialogFooter>
            <Button type="button" variant="app-outline" onClick={() => setConfirmDelete(false)} disabled={isDeleting}>{m.common_cancel()}</Button>
            <Button type="button" variant="app-danger" disabled={!usage || usageLoading || !!usageError || isDeleting} onClick={async () => {
              setIsDeleting(true); setDeleteError(null);
              try { await onDelete(row); setConfirmDelete(false); }
              catch (error) { setDeleteError(error instanceof Error ? error.message : String(error)); }
              finally { setIsDeleting(false); }
            }}>{isDeleting ? m.tunebrowserrow_deleting() : m.common_delete()}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
