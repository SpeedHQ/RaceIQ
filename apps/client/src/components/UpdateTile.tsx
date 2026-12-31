import { CircleAlert, Clock, Download, ExternalLink, RefreshCw } from "lucide-react";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { cn } from "@raceiq/frontend-pure/class-names";
import { m } from "@raceiq/client-platform/messages";
import { isClosingStage, updateStore, type UpdateView } from "@raceiq/client-platform/stores/update";
import { updateTitle } from "@raceiq/settings/ui";

export const UPDATE_TILE_SELECTOR = "[data-update-tile]";

/** Focuses the tile that is on screen: the sidebar's, or the phone header's. A hidden tile ignores focus. */
export function focusUpdateTile() {
  for (const tile of document.querySelectorAll<HTMLElement>(UPDATE_TILE_SELECTOR)) tile.focus({ preventScroll: true });
}

function tileLabel(update: UpdateView): string {
  const title = `${updateTitle(update)}, v${update.version}`;
  if (update.stage === "downloading") return `${title}, ${update.percent}%`;
  return update.live && update.stage === "available" ? `${title}. ${m.updates_after_session({ version: update.version })}` : title;
}

function TileIcon({ update }: { update: UpdateView }) {
  if (isClosingStage(update.stage)) return <RefreshCw aria-hidden="true" className="size-4 shrink-0" />;
  if (update.stage === "failed") return <CircleAlert aria-hidden="true" className="size-4 shrink-0" />;
  if (update.live) return <Clock aria-hidden="true" className="size-4 shrink-0" />;
  const Icon = update.stage === "link" ? ExternalLink : Download;
  return <Icon aria-hidden="true" className="size-4 shrink-0" />;
}

function DownloadProgress({ percent, compact }: { percent: UpdateView["percent"]; compact: boolean }) {
  return (
    <>
      <span aria-hidden="true" className={cn("absolute bg-app-accent/40", compact ? "inset-y-0 left-0" : "inset-x-0 bottom-0")} style={compact ? { width: `${percent}%` } : { height: `${percent}%` }} />
      <DotNumber value={String(percent)} className="relative text-app-label" />
      <span className="relative">%</span>
    </>
  );
}

/** The quiet update sign that stays until the new version is installed. It opens and closes the corner card. */
export function UpdateTile({ update, open, onToggle, labelClassName, compact = false }: { update: UpdateView; open: boolean; onToggle: () => void; labelClassName?: string; compact?: boolean }) {
  const downloading = update.stage === "downloading";
  const failed = update.stage === "failed";
  const waiting = update.live && !downloading && !failed;
  return (
    <button
      type="button"
      data-update-tile=""
      aria-label={tileLabel(update)}
      aria-pressed={open}
      onClick={onToggle}
      className={cn(
        "group/item flex shrink-0 items-center rounded-xl text-left text-sm font-medium text-app-text outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-app-accent",
        compact ? "h-10" : "mb-1.5 h-13.5 w-full gap-2.5 hover:bg-app-card",
      )}
    >
      <span
        className={cn(
          "relative flex shrink-0 items-center justify-center gap-1 overflow-hidden rounded-xl text-app-compact font-semibold tabular-nums",
          compact ? "h-10 min-w-10 gap-2 px-3" : "h-full w-10 flex-col",
          open ? "bg-app-selected" : waiting ? "text-app-text-secondary" : "bg-app-card-raised",
          failed && "text-status-danger",
        )}
      >
        {downloading ? (
          <DownloadProgress percent={update.percent} compact={compact} />
        ) : (
          <>
            <span className={cn("contents", !open && !waiting && !failed && "text-app-accent")}><TileIcon update={update} /></span>
            <span className="max-w-full truncate">{failed ? m.update_failed_status() : update.version}</span>
          </>
        )}
      </span>
      {!compact && <span className={labelClassName}>{updateTitle(update)}</span>}
    </button>
  );
}

export function toggleUpdateCard(update: UpdateView, open: boolean) {
  if (!open) updateStore.actions.open(update.live);
  else if (!isClosingStage(update.stage)) updateStore.actions.dismiss(update.version);
}
