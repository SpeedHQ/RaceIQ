import { X } from "lucide-react";
import { ReleaseNotes } from "@raceiq/settings/ui";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { m } from "@raceiq/client-platform/messages";
import { ReleaseList } from "./ReleaseList";

export function UpdateModal({ version, currentVersion, newReleases, fullReleaseNotes, currentReleaseNotes, currentReleaseDate, externalUpdateUrl, onClose }: { version: string; currentVersion: string; newReleases: { version: string; notes: string; date: string }[]; fullReleaseNotes: string | null; currentReleaseNotes: string | null; currentReleaseDate: string | null; externalUpdateUrl?: string | null; onClose: () => void }) {
  const releasesToDisplay = currentReleaseNotes ? [...newReleases, { version: currentVersion, notes: currentReleaseNotes, date: currentReleaseDate ?? "" }] : newReleases;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent size="md" showCloseButton={false} overlayClassName="bg-app-bg/60" className="max-h-[90vh] overflow-y-auto gap-0 bg-app-bg p-0">
        {/* Header */}
        <DialogHeader className="flex flex-row items-center justify-between gap-0 border-b border-app-border px-5 py-4">
          <DialogTitle id="update-modal-title" className="text-sm font-semibold text-app-text">
            {m.update_title_available()}
          </DialogTitle>
          <Button variant="close-action" size="icon-sm" onClick={onClose} aria-label={m.common_close()}>
            <X className="size-4" />
          </Button>
        </DialogHeader>

        {/* Body */}
        <div className="px-5 py-5 space-y-5">
          <p className="text-sm text-app-text-secondary">
            RaceIQ <span className="font-mono text-app-accent">v{version}</span> {m.update_ready_suffix()}
          </p>
          {fullReleaseNotes ? (
            <div className="max-h-52 overflow-y-auto">
              <ReleaseNotes notes={fullReleaseNotes} />
            </div>
          ) : (
            <ReleaseList releases={releasesToDisplay} />
          )}
          <div className="flex justify-end gap-3">
            {externalUpdateUrl ? (
              <a className="mr-auto self-center text-sm text-status-warning underline underline-offset-2" href={externalUpdateUrl} target="_blank" rel="noreferrer">
                {m.updates_external_download()}
              </a>
            ) : (
              <p className="mr-auto self-center text-sm text-app-text-muted">{m.updates_docker_managed()}</p>
            )}
            <Button variant="app-outline" size="app-md" onClick={onClose}>
              {m.update_later()}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
