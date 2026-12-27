import type { OverlayLayoutDraft } from "../hooks/useOverlayLayout";
import { layoutFailureMessage, layoutLabel, overlayGameName } from "../lib/overlay-layout-copy";
import { m } from "@raceiq/client-platform/messages";

/** What saving will do to a starter, and why the last save did not fully succeed. */
export function OverlaySaveStatus({ draft }: { draft: OverlayLayoutDraft }) {
  const { document, isStarter, save, activationFailed } = draft;
  if (!document) return null;
  const labels = { name: layoutLabel(document.selection, document.name), game: overlayGameName(document.gameId) };
  return <>
    {isStarter && <p className="text-xs text-app-text-muted">{m.overlays_presets_starter_hint(labels)}</p>}
    {save.isError && <p role="alert" className="text-sm text-destructive">{layoutFailureMessage(save.error, m.overlays_streaming_editor_save_error())}</p>}
    {activationFailed && <p role="alert" className="text-sm text-destructive">{m.overlays_presets_saved_not_active(labels)}</p>}
  </>;
}
