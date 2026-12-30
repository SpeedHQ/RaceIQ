import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { formatSignedSeconds } from "@raceiq/shared/core/delta-format";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { ArrowLeft, ChevronDown, Sparkles } from "lucide-react";
import type { ComponentProps } from "react";
import { CompareLapPicker, LAP_SIDES, type LapSide } from "./CompareLapPicker";
import { CompareViewTabs, type CompareViewTabsProps } from "./CompareViewTabs";
import { ComparisonTrackSelect, ReferenceModeToggle } from "./ComparisonSelectors";

/** One of the two laps. It opens the choice of its car and lap. */
function LapPill({ side, ...picker }: Omit<ComponentProps<typeof CompareLapPicker>, "trigger" | "triggerClass">) {
  const { lap } = picker;
  const { badge, badgeClass, label } = LAP_SIDES[side];
  return (
    <CompareLapPicker {...picker} side={side}
      triggerClass="flex h-[38px] min-w-0 max-w-full cursor-pointer items-center gap-2 rounded-full bg-app-card pr-3 pl-1.5 text-app-subtext font-medium text-app-text hover:bg-app-card-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent data-popup-open:bg-app-card-raised"
      trigger={<>
        <span className={`grid size-[26px] shrink-0 place-items-center rounded-full text-app-detail font-bold text-app-on-filled ${badgeClass}`}>{badge}</span>
        <span className="truncate">{lap ? `${m.compare_lap_label()} ${lap.lapNumber}` : label()}</span>
        {lap && <DotNumber value={formatLapTime(lap.lapTime)} className="text-app-heading" />}
        <ChevronDown size={14} aria-hidden="true" className="shrink-0" />
      </>} />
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

/** The slim header of Compare: what is compared, the views and the AI panel in one row. */
export function CompareFocusHeader({ onBack, track, laps, tabs, aiPanelOpen, aiPanelDisabled, onAiPanelToggle, aiControlsRef }: {
  onBack: () => void;
  track: Pick<ComponentProps<typeof ComparisonTrackSelect>, "trackGroups" | "selectedTrack" | "setSelectedTrack">;
  /** Left out where the page itself shows both laps. */
  laps?: {
    a: LapSide;
    b: LapSide;
    /** Where lap B can come from, in games that also record opponents. */
    reference?: ComponentProps<typeof ReferenceModeToggle>;
  };
  tabs: CompareViewTabsProps;
  aiPanelOpen: boolean;
  aiPanelDisabled: boolean;
  onAiPanelToggle: () => void;
  aiControlsRef: (element: HTMLDivElement | null) => void;
}) {
  return (
    <header data-compare-page-header="" className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2.5">
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2.5">
        <button type="button" aria-label={m.common_back()} title={m.common_back()} onClick={onBack}
          className="grid size-[38px] shrink-0 cursor-pointer place-items-center rounded-full bg-app-card text-app-text hover:bg-app-card-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent">
          <ArrowLeft aria-hidden="true" className="size-[18px]" />
        </button>
        <h1 className="text-app-visualization-emphasis leading-none font-semibold tracking-tight text-app-text">{m.label_compare()}</h1>
        <div className="w-40 min-w-0 max-w-full grow [&_input]:text-ellipsis @3xl/workspace:grow-0 @3xl/workspace:w-[clamp(10rem,calc(100cqw-76rem),18rem)]">
          <ComparisonTrackSelect {...track} ariaLabel={m.label_track()} className="h-[38px] rounded-full border-transparent bg-app-card pl-1.5 hover:bg-app-card-raised dark:bg-app-card" />
        </div>
      </div>
      {laps && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2.5">
        <LapPill {...laps.a} side="a" />
        {laps.a.lap && laps.b.lap && laps.a.lap.id !== laps.b.lap.id && <LapGap a={laps.a.lap} b={laps.b.lap} />}
        <LapPill {...laps.b} side="b">
          {laps.reference && <ReferenceModeToggle {...laps.reference} />}
        </LapPill>
      </div>}
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2.5">
        <CompareViewTabs {...tabs} />
        <div data-panel-header="compare-ai-panel" className="flex items-center gap-2">
          <Button data-panel-toggle="compare-ai-panel" type="button" variant="app-ghost" aria-pressed={aiPanelOpen} aria-expanded={aiPanelOpen} aria-controls={aiPanelOpen ? (tabs.bodyView === "spectate" ? "spectate-ai-panel" : "compare-ai-panel") : undefined} disabled={aiPanelDisabled} onClick={onAiPanelToggle}
            className="h-[38px] gap-2 !rounded-full border-transparent bg-app-card px-3.5 text-app-detail font-medium text-app-text hover:bg-app-card-raised hover:text-app-text aria-expanded:bg-app-selected">
            <Sparkles aria-hidden="true" />
            {m.ai_chat_title()}
          </Button>
          {aiPanelOpen && <div ref={aiControlsRef} className="shrink-0" />}
        </div>
      </div>
    </header>
  );
}
