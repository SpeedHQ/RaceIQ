import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import type { CompareBodyView } from "@raceiq/client-platform/routes/game-routes";
import { PairTimeLoss } from "@raceiq/session-analyse/ui";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { type ComponentProps, useRef } from "react";
import { CompareAiSidebar } from "./CompareAiSidebar";
import { CompareFocusView } from "./CompareFocusView";
import { CompareInputsReport } from "./CompareInputsReport";
import { CompareSummary, type CompareSummaryHandle } from "./CompareSummary";
import { useInputsReport } from "./compare-ai-hooks";
import type { SelectionChoices } from "./compare-track-groups";
import { useVisited } from "./compare-view-state";

function chatLap(lap: LapMeta, carNames: SelectionChoices["carNames"], fallback: string) {
  return { id: lap.id, label: `${(lap.carId && carNames.get(lap.carId)) || fallback} — ${m.compare_lap_label()} ${lap.lapNumber} (${formatLapTime(lap.lapTime)})`, lapTime: lap.lapTime };
}

type SummaryProps = Omit<ComponentProps<typeof CompareSummary>, "ref" | "gameId" | "comparison" | "replays" | "segments" | "onDistanceChange" | "report" | "className">;
type FocusProps = Omit<ComponentProps<typeof CompareFocusView>, "active" | "gameId" | "comparison">;

/** The views of two laps beside the AI panel, which stays open while the view changes. Spectate brings its own panel. */
export function ComparePairViews({ bodyView, gameId, comparison, choices, summary, focus, aiPanelOpen, aiControls }: {
  bodyView: CompareBodyView;
  gameId: GameId | null;
  /** Missing until two different laps can be compared. */
  comparison: ComparisonData | undefined;
  choices: SelectionChoices;
  summary: SummaryProps;
  focus: FocusProps;
  aiPanelOpen: boolean;
  aiControls: HTMLDivElement | null;
}) {
  const summaryRef = useRef<CompareSummaryHandle | null>(null);
  const { cursor, layout, track, replays } = focus;
  const shown = bodyView !== "spectate";
  const mounted = useVisited(shown);
  const mountFocus = useVisited(bodyView === "compare");
  const reportPair = useVisited(bodyView === "summary") ? comparison : undefined;
  const inputsReport = useInputsReport(reportPair?.lapA.id, reportPair?.lapB.id);
  const jumpToFrac = (frac: number) => {
    cursor.jumpToFrac(frac);
    summaryRef.current?.jumpToFrac(frac);
  };
  if (!mounted || (!comparison && bodyView !== "summary")) return null;
  return (
    <div ref={layout.containerRef} hidden={!shown} className={shown ? "relative flex min-w-0 flex-none flex-col gap-[14px] @5xl/workspace:min-h-0 @5xl/workspace:flex-1 @5xl/workspace:flex-row" : "hidden"}>
      {bodyView === "summary" && gameId && <CompareSummary {...summary} ref={summaryRef} gameId={gameId} comparison={comparison} replays={replays} segments={track.segmentTimings} onDistanceChange={cursor.moveFromChart}
        report={comparison && <CompareInputsReport report={inputsReport} trackSegments={track.segmentTimings} onJumpToFrac={jumpToFrac} />}
        className={`min-w-0 @5xl/workspace:-mb-7 @5xl/workspace:-ml-7 @5xl/workspace:min-h-0 @5xl/workspace:flex-1 @5xl/workspace:overflow-x-hidden @5xl/workspace:overflow-y-auto @5xl/workspace:pb-7 @5xl/workspace:pl-7 ${aiPanelOpen && comparison ? "" : "@5xl/workspace:-mr-7 @5xl/workspace:pr-7"}`} />}
      {comparison && mountFocus && <CompareFocusView {...focus} active={bodyView === "compare"} gameId={gameId} comparison={comparison} />}
      {comparison && bodyView === "time-loss" && gameId && (
        <div id="compare-body-time-loss" role="tabpanel" aria-labelledby="compare-tab-time-loss" className="flex min-h-[38rem] min-w-0 flex-1 flex-col @5xl/workspace:min-h-0">
          <PairTimeLoss key={`${comparison.lapA.id}:${comparison.lapB.id}`} gameId={gameId} lap={comparison.lapA} reference={comparison.lapB} />
        </div>
      )}
      {comparison && aiPanelOpen && (
        <CompareAiSidebar
          lapA={chatLap(comparison.lapA, choices.carNames, m.compare_car_a_fallback())}
          lapB={chatLap(comparison.lapB, choices.carNames, m.compare_car_b_fallback())}
          headerTarget={shown ? aiControls : null}
          width={layout.aiPanelWidth}
          segments={track.segmentTimings}
          keyTerms={choices.chatKeyTerms}
        />
      )}
    </div>
  );
}
