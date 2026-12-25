import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { useOverlayHost } from "../hooks/useOverlayHost";
import { useOverlayLayoutDraft } from "../hooks/useOverlayLayout";
import { useVisibleExperimentRun } from "../hooks/useExperimentPanel";
import { addPlacement, canAddPlacement } from "../lib/overlay-layout-edit";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";

function Offer() {
  const { query, save, layout, edit } = useOverlayLayoutDraft();
  const saveSettings = useSaveSettings();
  const dismiss = () => saveSettings.mutate({ experimentWidgetOfferDismissed: true });
  if (!query.data || !canAddPlacement(query.data) || query.data.placements.some((placement) => placement.widget === "experiment")) return null;
  const add = () => {
    const next = addPlacement(layout, "experiment", crypto.randomUUID());
    edit(() => next);
    save.mutate(next, { onSuccess: dismiss });
  };
  return (
    <aside aria-label={m.overlays_experiment_offer_title()} className="flex flex-wrap items-center gap-3 rounded-lg border border-app-border bg-app-surface p-3 text-app-text">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{m.overlays_experiment_offer_title()}</p>
        <p className="text-app-detail text-app-text-muted">{m.overlays_experiment_offer_body()}</p>
        {save.isError ? <p role="alert" className="text-app-detail text-status-danger">{m.overlays_experiment_offer_failed()}</p> : null}
      </div>
      <Button type="button" size="app-sm" variant="app-primary" disabled={save.isPending} onClick={add}>{m.overlays_experiment_offer_add()}</Button>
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
