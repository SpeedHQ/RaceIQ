import { Button } from "@raceiq/client-ui/button";
import { cn } from "@raceiq/frontend-pure/class-names";
import { m } from "@raceiq/client-platform/messages";
import { installUpdate, type UpdateView } from "@raceiq/client-platform/stores/update";

const PILL = "h-9 !rounded-full border-transparent px-4 text-app-detail font-semibold";
const PRIMARY = `${PILL} bg-app-text text-app-card hover:bg-app-text-secondary hover:text-app-card`;
export const QUIET_PILL = `${PILL} bg-app-text/10 text-app-text hover:bg-app-text/15 hover:text-app-text`;

export function updateTitle({ stage }: UpdateView): string {
  if (stage === "failed") return m.update_failed();
  if (stage === "complete") return m.update_title_complete();
  return stage === "downloading" || stage === "finishing" || stage === "restarting" ? m.update_title_updating() : m.about_update_available();
}

function installText({ stage, live, version, error }: UpdateView): string {
  if (stage === "failed" && error) return error;
  return live ? m.updates_after_session({ version }) : m.updates_restart_notice();
}

function closingText({ stage, desktop }: UpdateView): string {
  if (stage === "finishing") return desktop ? m.desktop_update_finishing() : m.label_running_installer();
  return desktop ? m.desktop_update_restarting() : m.updates_reconnecting();
}

function statusText(update: UpdateView): string {
  switch (update.stage) {
    case "available":
    case "failed":
      return installText(update);
    case "downloading":
      return m.updates_restart_notice();
    case "link":
      return m.updates_external_download();
    case "managed":
      return m.updates_docker_managed();
    case "finishing":
    case "restarting":
      return closingText(update);
    case "complete":
      return m.updates_complete();
  }
}

/** What happens next, with the download bar while there is one. */
export function UpdateStatus({ update, className }: { update: UpdateView; className?: string }) {
  const downloading = update.stage === "downloading";
  return (
    <div className={cn("space-y-3 text-app-detail text-app-text-secondary", className)}>
      {downloading && (
        <div role="progressbar" aria-label={m.desktop_update_downloading()} aria-valuemin={0} aria-valuemax={100} aria-valuenow={update.percent} className="h-1 overflow-hidden rounded-full bg-app-text/10">
          <div className="h-full rounded-full bg-app-accent" style={{ width: `${update.percent}%` }} />
        </div>
      )}
      <p className={cn("text-pretty", update.stage === "failed" && "text-status-danger")}>{statusText(update)}</p>
      {update.stage === "failed" && update.live && <p>{m.updates_after_session({ version: update.version })}</p>}
    </div>
  );
}

/** Install, retry or the download link: whichever this copy of RaceIQ can do now. */
export function UpdateAction({ update }: { update: UpdateView }) {
  if (update.stage === "link" && update.url) {
    return (
      <Button nativeButton={false} className={PRIMARY} render={<a href={update.url} target="_blank" rel="noreferrer" />}>
        {m.label_download()}
      </Button>
    );
  }
  if (update.stage !== "available" && update.stage !== "failed") return null;
  return (
    <Button type="button" className={PRIMARY} disabled={update.live} onClick={() => void installUpdate()}>
      {update.stage === "failed" ? m.label_retry() : m.label_install_update()}
    </Button>
  );
}
