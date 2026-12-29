import { Popover } from "@base-ui/react/popover";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { formatSignedSeconds } from "@raceiq/shared/core/delta-format";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { ChevronDown } from "lucide-react";
import { type ComponentProps, type ReactNode, useState } from "react";
import { CompareOverviewPicker } from "./CompareOverviewPicker";
import { CompareViewTabs, type CompareViewTabsProps } from "./CompareViewTabs";
import { ComparisonTrackSelect, ReferenceModeToggle } from "./ComparisonSelectors";

type LapPicker = Omit<ComponentProps<typeof CompareOverviewPicker>, "side">;
type LapSide = LapPicker & { lap: LapMeta | null };

const SIDES = {
  a: { badge: "A", badgeClass: "bg-comparison-lap-a", label: () => m.compare_lap_a() },
  b: { badge: "B", badgeClass: "bg-comparison-lap-b", label: () => m.compare_lap_b() },
} as const;

/** One of the two laps. It opens the choice of its car and lap. */
function LapPill({ side, lap, children, ...picker }: LapSide & { side: "a" | "b"; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const { badge, badgeClass, label } = SIDES[side];
  const lapName = lap && `${m.compare_lap_label()} ${lap.lapNumber}`;
  const lapTime = lap && formatLapTime(lap.lapTime);
  const carName = picker.carId && picker.carNames.get(picker.carId);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger aria-label={[label(), lapName, lapTime, carName].filter(Boolean).join(" · ")} title={carName || undefined}
        className="flex h-[38px] min-w-0 max-w-full cursor-pointer items-center gap-2 rounded-full bg-app-card pr-3 pl-1.5 text-app-subtext font-medium text-app-text hover:bg-app-card-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent data-popup-open:bg-app-card-raised">
        <span className={`grid size-[26px] shrink-0 place-items-center rounded-full text-app-detail font-bold text-app-on-filled ${badgeClass}`}>{badge}</span>
        <span className="truncate">{lapName ?? label()}</span>
        {lapTime && <DotNumber value={lapTime} className="text-app-heading" />}
        <ChevronDown size={14} aria-hidden="true" className="shrink-0" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="start" sideOffset={6} collisionPadding={8} className="isolate z-50 outline-none">
          <Popover.Popup aria-label={label()} className="grid w-80 max-w-[calc(100vw-2rem)] gap-3 rounded-[14px] border border-app-border-input bg-app-card-raised p-4 text-app-text outline-none">
            {children}
            <CompareOverviewPicker {...picker} side={side} onLapChange={(id) => {
              picker.onLapChange(id);
              if (id != null) setOpen(false);
            }} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function LapGap({ a, b }: { a: LapMeta; b: LapMeta }) {
  const gap = a.lapTime - b.lapTime;
  const color = Math.abs(gap) < 0.0005 ? "text-app-text-secondary" : gap < 0 ? "text-[var(--delta-gain)]" : "text-[var(--delta-loss)]";
  return (
    <span className={`shrink-0 text-app-subtext font-semibold whitespace-nowrap tabular-nums ${color}`}>
      <span className="sr-only">{m.label_delta()} </span>{formatSignedSeconds(gap)}
    </span>
  );
}

/** The header of the Focus View: what is compared, the views and the AI panel in one row. */
export function CompareFocusHeader({ track, lapA, lapB, reference, overview, tabs, aiPanelOpen, aiPanelDisabled, onAiPanelToggle, aiControlsRef }: {
  track: Pick<ComponentProps<typeof ComparisonTrackSelect>, "trackGroups" | "selectedTrack" | "setSelectedTrack">;
  lapA: LapSide;
  lapB: LapSide;
  /** Where lap B can come from, in games that also record opponents. */
  reference?: ComponentProps<typeof ReferenceModeToggle>;
  overview: ReactNode;
  tabs: CompareViewTabsProps;
  aiPanelOpen: boolean;
  aiPanelDisabled: boolean;
  onAiPanelToggle: () => void;
  aiControlsRef: (element: HTMLDivElement | null) => void;
}) {
  return (
    <header data-compare-page-header="" className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2.5">
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2.5">
        <h1 className="text-app-visualization-emphasis leading-none font-semibold tracking-tight text-app-text">{m.label_compare()}</h1>
        <div className="min-w-0 max-w-full grow basis-40 @3xl/workspace:grow-0">
          <ComparisonTrackSelect {...track} ariaLabel={m.label_track()} className="h-[38px] rounded-full border-transparent bg-app-card pl-1.5 hover:bg-app-card-raised dark:bg-app-card" />
        </div>
        {overview}
      </div>
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2.5">
        <LapPill {...lapA} side="a" />
        {lapA.lap && lapB.lap && lapA.lap.id !== lapB.lap.id && <LapGap a={lapA.lap} b={lapB.lap} />}
        <LapPill {...lapB} side="b">
          {reference && <ReferenceModeToggle {...reference} />}
        </LapPill>
      </div>
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2.5">
        <CompareViewTabs {...tabs} look="pills" />
        <div data-panel-header="compare-ai-panel" className="flex items-center gap-2">
          <Button data-panel-toggle="compare-ai-panel" type="button" variant="app-outline" aria-pressed={aiPanelOpen} aria-expanded={aiPanelOpen} aria-controls={aiPanelOpen ? "compare-ai-panel" : undefined} disabled={aiPanelDisabled} onClick={onAiPanelToggle}
            className={`h-[38px] !rounded-full px-[15px] text-app-detail font-semibold !border-app-accent ${aiPanelOpen ? "bg-app-card-raised text-app-accent hover:bg-app-surface-hover hover:text-app-accent" : "bg-app-accent text-app-on-filled hover:bg-app-accent-hover hover:text-app-on-filled"}`}>
            {m.label_ai_analysis()}
          </Button>
          {aiPanelOpen && <div ref={aiControlsRef} className="shrink-0" />}
        </div>
      </div>
    </header>
  );
}
