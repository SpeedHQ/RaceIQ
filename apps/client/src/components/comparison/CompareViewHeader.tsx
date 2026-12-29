import { m } from "@raceiq/client-platform/messages";
import { COMPARE_BODY_VIEWS, type CompareBodyView } from "@raceiq/client-platform/routes/game-routes";
import { Button } from "@raceiq/client-ui/button";
import { Sparkles } from "lucide-react";

/** The view a tab list key moves to from the tab at `index`. */
function tabForKey(key: string, index: number): CompareBodyView | undefined {
  const count = COMPARE_BODY_VIEWS.length;
  switch (key) {
    case "ArrowLeft": return COMPARE_BODY_VIEWS[(index + count - 1) % count];
    case "ArrowRight": return COMPARE_BODY_VIEWS[(index + 1) % count];
    case "Home": return COMPARE_BODY_VIEWS[0];
    case "End": return COMPARE_BODY_VIEWS[count - 1];
  }
}

const VIEW_LABELS: Record<CompareBodyView, () => string> = {
  spectate: () => m.spectate_view(),
  compare: () => m.compare_focus_view(),
  "time-loss": () => m.time_loss_title(),
};

function AiPanelToggle({ open, disabled, onToggle }: { open: boolean; disabled: boolean; onToggle: () => void }) {
  return (
    <Button data-panel-toggle="compare-ai-panel" type="button" variant="app-outline" aria-pressed={open} aria-expanded={open} aria-controls={open ? "compare-ai-panel" : undefined} disabled={disabled} onClick={onToggle}
      className={`m-0.5 ml-1 flex h-8 shrink-0 items-center justify-center gap-1 border-app-accent px-3 text-app-label font-semibold ${open ? "bg-app-accent text-app-on-filled hover:bg-app-accent" : "bg-transparent text-app-accent hover:bg-app-accent/10"}`}>
      <Sparkles size={14} aria-hidden="true" /><span className="truncate">{m.label_ai_analysis()}</span>
    </Button>
  );
}

/** The tabs of the comparison views, with room for the controls of the open view. */
export function CompareViewHeader({ bodyView, onViewChange, spectateControlsRef, aiPanelOpen, aiPanelDisabled, onAiPanelToggle, aiControlsRef }: {
  bodyView: CompareBodyView;
  onViewChange: (view: CompareBodyView) => void;
  spectateControlsRef: (element: HTMLDivElement | null) => void;
  aiPanelOpen: boolean;
  aiPanelDisabled: boolean;
  onAiPanelToggle: () => void;
  aiControlsRef: (element: HTMLDivElement | null) => void;
}) {
  return (
    <div className="-mt-2 -mb-4 flex shrink-0 flex-wrap items-end justify-between gap-x-2 gap-y-2 border-b border-app-border text-app-label">
      <div role="tablist" aria-label={m.spectate_body_views()} className="flex gap-2">
        {COMPARE_BODY_VIEWS.map((view, index) => (
          <button key={view} id={`compare-tab-${view}`} type="button" role="tab" aria-controls={`compare-body-${view}`} aria-selected={view === bodyView} tabIndex={view === bodyView ? 0 : -1}
            className={`border-b-2 px-1 pb-2 focus-visible:outline-2 focus-visible:outline-app-accent ${view === bodyView ? "border-app-accent text-app-accent" : "border-transparent text-app-text-secondary hover:text-app-text"}`}
            onClick={() => onViewChange(view)}
            onKeyDown={(event) => {
              const next = tabForKey(event.key, index);
              if (!next) return;
              event.preventDefault();
              onViewChange(next);
              document.getElementById(`compare-tab-${next}`)?.focus();
            }}>
            {VIEW_LABELS[view]()}
          </button>
        ))}
      </div>
      <div className="relative ml-auto flex max-w-full min-w-0 flex-wrap items-end justify-end gap-2">
        {bodyView === "spectate" && <div ref={spectateControlsRef} className="flex min-w-0 max-w-full flex-wrap items-end justify-end" />}
        {bodyView === "compare" && <div data-panel-header="compare-ai-panel" className="flex items-center gap-2">
          <AiPanelToggle open={aiPanelOpen} disabled={aiPanelDisabled} onToggle={onAiPanelToggle} />
          {aiPanelOpen && <div ref={aiControlsRef} className="shrink-0" />}
        </div>}
      </div>
    </div>
  );
}
