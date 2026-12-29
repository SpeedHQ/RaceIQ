import { m } from "@raceiq/client-platform/messages";
import { COMPARE_BODY_VIEWS, type CompareBodyView } from "@raceiq/client-platform/routes/game-routes";
import { type RefObject, useLayoutEffect, useRef } from "react";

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
  summary: () => m.compare_summary(),
  spectate: () => m.spectate_view(),
  compare: () => m.compare_focus_view(),
  "time-loss": () => m.time_loss_title(),
};

const LOOK = {
  underline: {
    list: "flex gap-2",
    tab: "border-b-2 px-1 pb-2 focus-visible:outline-2 focus-visible:outline-app-accent",
    selected: "border-app-accent text-app-accent",
    idle: "border-transparent text-app-text-secondary hover:text-app-text",
  },
  pills: {
    list: "flex max-w-full min-w-0 overflow-x-auto rounded-full bg-app-card p-[3px]",
    tab: "h-8 shrink-0 cursor-pointer whitespace-nowrap rounded-full px-[11px] text-app-detail font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent",
    selected: "bg-app-surface-hover text-app-text",
    idle: "text-app-text-secondary hover:text-app-text",
  },
} as const;

export interface CompareViewTabsProps {
  bodyView: CompareBodyView;
  onViewChange: (view: CompareBodyView) => void;
  /** True while a tab is opening a view. The header changes with the view, so the new tabs take the focus over. */
  takeFocusRef?: RefObject<boolean>;
}

export function CompareViewTabs({ bodyView, onViewChange, takeFocusRef, look }: CompareViewTabsProps & { look: keyof typeof LOOK }) {
  const selectedTabRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (takeFocusRef?.current) selectedTabRef.current?.focus({ preventScroll: true });
  }, [takeFocusRef]);
  const classes = LOOK[look];
  return (
    <div role="tablist" aria-label={m.spectate_body_views()} className={classes.list}>
      {COMPARE_BODY_VIEWS.map((view, index) => (
        <button key={view} ref={view === bodyView ? selectedTabRef : undefined} id={`compare-tab-${view}`} type="button" role="tab" aria-controls={`compare-body-${view}`} aria-selected={view === bodyView} tabIndex={view === bodyView ? 0 : -1}
          className={`${classes.tab} ${view === bodyView ? classes.selected : classes.idle}`}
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
  );
}
