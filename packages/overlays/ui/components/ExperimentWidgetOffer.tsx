import { useQuery } from "@tanstack/react-query";
import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { activeOverlayLayoutQuery } from "../hooks/overlay-layout-queries";
import { useOverlayHost } from "../hooks/useOverlayHost";
import { useOverlayLayoutDraft } from "../hooks/useOverlayLayout";
import { useOverlayPresetList } from "../hooks/useOverlayPresets";
import { useVisibleExperimentRun } from "../hooks/useExperimentPanel";
import { documentName } from "../lib/overlay-layout-copy";
import { addPlacement, canAddPlacement } from "../lib/overlay-layout-edit";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";

/** Experiment runs exist only for Assetto Corsa Evo. */
const EXPERIMENT_GAME = "ac-evo";

function Offer() {
  const active = useQuery(activeOverlayLayoutQuery(EXPERIMENT_GAME)).data;
  const presets = useOverlayPresetList(EXPERIMENT_GAME).data;
  const document = active && presets ? { ...active, name: documentName(active.selection, presets), active: true } : null;
  const { save, activate, activationFailed } = useOverlayLayoutDraft(document);
  const saveSettings = useSaveSettings();
  const dismiss = () => saveSettings.mutate({ experimentWidgetOfferDismissed: true });
  if (!document || !canAddPlacement(document.layout) || document.layout.placements.some((placement) => placement.widget === "experiment")) return null;
  const add = () => {
    // The changed layout is already stored; saving again would store a second copy.
    if (activationFailed && save.data) {
      activate.mutate({ gameId: EXPERIMENT_GAME, selection: save.data.preset.id }, { onSuccess: dismiss });
      return;
    }
    save.mutate({ ...document, layout: addPlacement(document.layout, "experiment", crypto.randomUUID()) }, {
      onSuccess: (saved) => { if (!saved.activationFailed) dismiss(); },
    });
  };
  return (
    <aside aria-label={m.overlays_experiment_offer_title()} className="flex flex-wrap items-center gap-3 rounded-lg border border-app-border bg-app-surface p-3 text-app-text">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{m.overlays_experiment_offer_title()}</p>
        <p className="text-app-detail text-app-text-muted">{m.overlays_experiment_offer_body()}</p>
        {save.isError || activationFailed ? <p role="alert" className="text-app-detail text-status-danger">{m.overlays_experiment_offer_failed()}</p> : null}
      </div>
      <Button type="button" size="app-sm" variant="app-primary" disabled={save.isPending || activate.isPending} onClick={add}>{m.overlays_experiment_offer_add()}</Button>
      <Button type="button" size="app-sm" variant="app-ghost" onClick={dismiss}>{m.overlays_experiment_offer_dismiss()}</Button>
    </aside>
  );
}

/** One-time dashboard offer once an AC Evo run is open; the widget is never added without a click. */
export function ExperimentWidgetOffer() {
  const enabled = useFeatureFlag("gameOverlays");
  const host = useOverlayHost();
  const run = useVisibleExperimentRun();
  const { displaySettings, settingsLoaded } = useSettings();
  if (!enabled || !run || run.state === "ended" || !settingsLoaded || displaySettings.experimentWidgetOfferDismissed) return null;
  if (!host.status || host.status.state === "unsupported") return null;
  return <Offer />;
}
