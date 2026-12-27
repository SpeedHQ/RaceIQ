import { SetupSections } from "./SetupSections";
import { m } from "@raceiq/client-platform/messages";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { useSetupFileContent } from "../queries/setup-files";


/** Read-only modal showing the picked setup file — human-readable sections
 *  when available, otherwise parsed JSON pretty-printed for ACC or decoded
 *  wire-tree text for AC Evo .carsetup files. */


export function SetupContentModal({ gameId, path, fileName, onClose }: { gameId: "acc" | "ac-evo"; path: string; fileName: string; onClose: () => void }) {
  const { data, isLoading, error } = useSetupFileContent(gameId, path);
  const sections = data?.sections?.length ? data.sections : null;
  const body = data?.formatted ?? (data?.setup ? JSON.stringify(data.setup, null, 2) : null);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* Composition-only sizing/layout keeps picker viewport scrollable; DialogContent owns surface, border, and radius. */}
      <DialogContent size="lg" className="@container/setup-file flex h-[60vh] w-[min(94vw,720px)] max-w-[720px] flex-col">
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="truncate">{data?.fileName ?? fileName}</DialogTitle>
          {data?.presetId && <DialogDescription className="truncate">Preset {data.presetId}</DialogDescription>}
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-auto">
          {isLoading && <div className="text-sm text-muted-foreground">{m.common_loading()}</div>}
          {(error || data?.error) && <div className="text-sm text-status-danger">{data?.error ?? m.experiment_setup_read_error()}</div>}
          {sections && <SetupSections sections={sections} />}
          {!sections && body && <pre className="text-app-label leading-relaxed whitespace-pre-wrap font-mono">{body}</pre>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
