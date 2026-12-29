import { X } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@raceiq/client-ui/dialog";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import type { UpdateView } from "@raceiq/client-platform/stores/update";
import { ReleaseNotes } from "../ReleaseNotes";
import { QUIET_PILL, UpdateAction, UpdateStatus } from "./UpdateDetails";

const releaseDate = (date: string) => new Date(date).toLocaleDateString(getLocale(), { year: "numeric", month: "short", day: "numeric" });

/** The "Release notes" button and the centred dialog it opens. Later closes the dialog, then calls `onLater`. */
export function ReleaseNotesDialog({ update, onLater }: { update: UpdateView; onLater?: () => void }) {
  const [open, setOpen] = useState(false);
  const later = useRef(false);
  if (update.releases.length === 0) return null;
  const canDecide = update.stage === "available" || update.stage === "link" || update.stage === "failed";
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => {
        if (isOpen || !later.current) return;
        later.current = false;
        onLater?.();
      }}
    >
      <DialogTrigger render={<Button type="button" className={QUIET_PILL} />}>{m.updates_release_notes()}</DialogTrigger>
      <DialogContent
        size="lg"
        showCloseButton={false}
        overlayClassName="bg-app-bg/70"
        className="flex max-h-[min(45rem,calc(100dvh-2rem))] w-[calc(100%-2rem)] flex-col gap-4 overflow-hidden rounded-2xl border-transparent bg-app-card-raised p-5 shadow-none ring-0"
      >
        <div className="flex shrink-0 items-center justify-between gap-3">
          <DialogTitle className="text-app-heading font-semibold">
            {m.updates_release_notes()} <span className="font-medium tabular-nums text-app-text-secondary">v{update.version}</span>
          </DialogTitle>
          <Button type="button" variant="close-action" size="icon-sm" aria-label={m.common_close()} onClick={() => setOpen(false)}>
            <X aria-hidden="true" className="size-4" />
          </Button>
        </div>
        <section tabIndex={0} aria-label={m.updates_release_notes()} className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-app-accent">
          {update.releases.map((release) => (
            <div key={release.version} className="space-y-2">
              <p className="flex gap-3 text-app-detail text-app-text-secondary">
                {update.releases.length > 1 && <span className="font-semibold tabular-nums text-app-text">v{release.version}</span>}
                {release.date && <span>{m.updates_released()} {releaseDate(release.date)}</span>}
              </p>
              <ReleaseNotes notes={release.notes} className="!max-w-none !border-0 !bg-transparent !p-0" />
            </div>
          ))}
        </section>
        <div className="flex shrink-0 flex-col gap-3 @lg/dialog:flex-row @lg/dialog:items-center @lg/dialog:justify-between">
          <UpdateStatus update={update} className="min-w-0 flex-1" />
          <div className="flex shrink-0 gap-2">
            <UpdateAction update={update} />
            <Button
              type="button"
              className={QUIET_PILL}
              onClick={() => {
                later.current = canDecide;
                setOpen(false);
              }}
            >
              {canDecide ? m.update_later() : m.common_close()}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
