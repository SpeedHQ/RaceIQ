import { useMemo } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { useLmuSetupContent } from "../queries/lmu-setups";
import { LmuSetupCompare } from "./LmuSetupCompare";
import { parseLmuSetupContent } from "./lmu-setup-file";

function useComparedSetup(path: string) {
  const content = useLmuSetupContent(path);
  const parsed = useMemo(() => (content.data ? parseLmuSetupContent(content.data) : null), [content.data]);
  return { fileName: content.data?.fileName ?? path, document: parsed?.document ?? null, error: content.error?.message ?? parsed?.error ?? null };
}

export function LmuSetupCompareDialog({ paths, onClose, onExplain }: { paths: readonly [string, string]; onClose: () => void; onExplain: (parameter: string) => void }) {
  const a = useComparedSetup(paths[0]);
  const b = useComparedSetup(paths[1]);
  const error = a.error ?? b.error;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size="wide">
        <DialogHeader>
          <DialogTitle>{m.lmu_setup_ws_compare()}</DialogTitle>
          <DialogDescription>{m.lmu_setup_ws_compare_originals()}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-x-6 gap-y-1">
          <span>A · <strong>{a.fileName}</strong></span>
          <span>B · <strong>{b.fileName}</strong></span>
        </div>
        {error && <p role="alert" className="text-status-danger">{error}</p>}
        {!error && (a.document && b.document ? <LmuSetupCompare a={a.document} b={b.document} onExplain={onExplain} /> : <p role="status">{m.common_loading()}</p>)}
      </DialogContent>
    </Dialog>
  );
}
