import { useState } from "react";
import type { ExperimentVersion } from "../../../contracts";
import { m } from "@raceiq/client-platform/messages";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { useSetTestNote } from "../../queries/experiments";
import { CARD_PILL } from "../../tune/browser/styles";

/** Generic free-text per-node editor. Seeds from the node's stored value,
 *  saves via the supplied mutation, and only enables Save when the text
 *  actually changed. Backs both the driver comment and the engineer notes. */
function NodeTextEditor({
  label,
  value,
  placeholder,
  pending,
  error,
  onSave,
  rows = 2,
}: {
  label: string;
  value: string | null;
  placeholder: string;
  pending: boolean;
  error: unknown;
  onSave: (next: string | null, done: () => void) => void;
  rows?: number;
}) {
  const [draft, setDraft] = useState(value ?? "");
  // Re-seed when the server value changes (e.g. after undo) unless the user is
  // mid-edit with unsaved changes.
  const [dirty, setDirty] = useState(false);
  const current = value ?? "";
  const trimmed = draft.trim();
  const changed = trimmed !== current;

  return (
    <div className="px-3.5 py-3 space-y-1.5">
      <div className="text-app-detail text-app-text-muted">{label}</div>
      <textarea
        value={dirty ? draft : current}
        onChange={(e) => {
          setDirty(true);
          setDraft(e.target.value);
        }}
        rows={rows}
        placeholder={placeholder}
        className="w-full resize-y rounded-xl bg-app-selected px-3 py-2 text-app-detail text-app-text placeholder:text-app-text-muted focus:border-app-accent focus:outline-none"
      />
      {dirty && changed && (
        <div className="flex items-center gap-2">
          <button type="button" className={CARD_PILL} onClick={() => onSave(trimmed === "" ? null : trimmed, () => setDirty(false))} disabled={pending}>
            {pending ? m.common_saving() : m.common_save()}
          </button>
          <button type="button" className={CARD_PILL}
            onClick={() => {
              setDirty(false);
              setDraft(current);
            }}
          >
            {m.common_cancel()}
          </button>
          {error != null && <span className="text-app-caption text-status-danger">{(error as Error).message}</span>}
        </div>
      )}
    </div>
  );
}

/** Driver's subjective feel comment for this version. */
function DriverCommentEditor({ sessionId, versionId, note, rows }: { sessionId: number; versionId: number; note: string | null; rows?: number }) {
  const setNote = useSetTestNote();
  return (
    <NodeTextEditor
      label={m.experiment_driver_comment()}
      value={note}
      placeholder={m.experiment_driver_comment_placeholder()}
      pending={setNote.isPending}
      error={setNote.error}
      rows={rows}
      onSave={(next, done) => setNote.mutate({ sessionId, versionId, driverComment: next }, { onSuccess: done })}
    />
  );
}

/** Engineer/AI note — reasoning on this version, written by the setup engineer
 *  and persisted across chat compaction. READ-ONLY in the UI: only the setup
 *  engineer agent edits it, so the driver can't accidentally clobber it. */
function EngineerNotesView({ notes }: { notes: string | null }) {
  return (
    <div className="px-3 py-2 space-y-1">
      <div className="text-app-detail text-app-text-muted">{m.experiment_engineer_notes()}</div>
      {notes ? (
        <p className="text-app-detail text-app-text whitespace-pre-wrap max-h-64 overflow-y-auto">{notes}</p>
      ) : (
        <p className="text-app-detail text-app-text-muted italic">{m.experiment_no_engineer_notes()}</p>
      )}
    </div>
  );
}

/** Modal wrapping both per-node comment editors, opened from a node's "Notes" button. */
export function NotesModal({ sessionId, test, onClose }: { sessionId: number; test: ExperimentVersion; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="wide" showCloseButton={false} overlayClassName="bg-app-bg/60" layout="scrollable">
        <DialogHeader>
          <DialogTitle className="text-app-heading font-medium text-app-text">
            <span className="font-mono">{test.label}</span> — {m.experiment_notes()}
          </DialogTitle>
        </DialogHeader>
        <div className="grid gap-px overflow-hidden rounded-2xl bg-app-card-raised sm:grid-cols-2">
          <DriverCommentEditor sessionId={sessionId} versionId={test.id} note={test.driverComment} rows={8} />
          <EngineerNotesView notes={test.notes} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
