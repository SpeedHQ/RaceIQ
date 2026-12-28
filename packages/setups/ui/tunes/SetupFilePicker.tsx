import { type ReactNode, useMemo } from "react";
import { SetupSections } from "./SetupSections";
import { m } from "@raceiq/client-platform/messages";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { lmuSetupSections } from "../lmu/lmu-setup-editor-adapter";
import { parseLmuSetupContent } from "../lmu/lmu-setup-file";
import { useLmuSetupContent } from "../queries/lmu-setups";
import { useSetupFileContent } from "../queries/setup-files";


/** Read-only modal showing the picked setup file — human-readable sections
 *  when available, otherwise parsed JSON pretty-printed for ACC or decoded
 *  wire-tree text for AC Evo .carsetup files. */


export function SetupContentModal({ gameId, path, fileName, onClose }: { gameId: "acc" | "ac-evo"; path: string; fileName: string; onClose: () => void }) {
  const { data, isLoading, error } = useSetupFileContent(gameId, path);
  const sections = data?.sections?.length ? data.sections : null;
  const body = data?.formatted ?? (data?.setup ? JSON.stringify(data.setup, null, 2) : null);
  return (
    <SetupContentDialog title={data?.fileName ?? fileName} description={data?.presetId ? `Preset ${data.presetId}` : undefined} loading={isLoading} error={error || data?.error ? (data?.error ?? m.experiment_setup_read_error()) : null} onClose={onClose}>
      {sections && <SetupSections sections={sections} />}
      {!sections && body && <pre className="text-app-label leading-relaxed whitespace-pre-wrap font-mono">{body}</pre>}
    </SetupContentDialog>
  );
}

function SetupContentDialog({ title, description, loading, error, onClose, children }: { title: string; description?: string; loading: boolean; error: string | null; onClose: () => void; children: ReactNode }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* Composition-only sizing/layout keeps picker viewport scrollable; DialogContent owns surface, border, and radius. */}
      <DialogContent size="lg" className="@container/setup-file flex h-[60vh] w-[min(94vw,720px)] max-w-[720px] flex-col">
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="truncate">{title}</DialogTitle>
          {description && <DialogDescription className="truncate">{description}</DialogDescription>}
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-auto">
          {loading && <div className="text-sm text-muted-foreground">{m.common_loading()}</div>}
          {error && <div className="text-sm text-status-danger">{error}</div>}
          {children}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function LmuSetupContentModal({ path, fileName, onClose }: { path: string; fileName: string; onClose: () => void }) {
  const content = useLmuSetupContent(path);
  const parsed = useMemo(() => (content.data ? parseLmuSetupContent(content.data) : null), [content.data]);
  return (
    <SetupContentDialog title={content.data?.fileName ?? fileName} loading={content.isLoading} error={content.error?.message ?? parsed?.error ?? null} onClose={onClose}>
      {parsed?.document && <SetupSections sections={lmuSetupSections(parsed.document)} />}
    </SetupContentDialog>
  );
}
