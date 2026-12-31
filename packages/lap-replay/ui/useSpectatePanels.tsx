import { formatLapTime } from "@raceiq/client-platform/format/format";
import { useLocalStorage } from "@raceiq/client-platform/hooks/useLocalStorage";
import { m } from "@raceiq/client-platform/messages";
import type { ReplaySession } from "@raceiq/lap-replay-contracts";
import { RACING_LINE_GAMES } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { useCallback, useMemo, useState } from "react";
import { useReplayHost } from "./host";
import { CLASSIC_PRESET } from "./panel-dock";
import { RacingLinePanel } from "./racing-line/RacingLinePanel";
import { ReplaySegmentsPanel } from "./ReplaySegmentsPanel";
import { SpectateCarPanel } from "./SpectateCarPanel";
import { SpectateDataPanel } from "./SpectateDataPanel";
import { SpectateInsightsPanel } from "./SpectateInsightsPanel";
import { SpectateTelemetryPanel } from "./SpectateTelemetryPanel";
import type { SpectateViewProps } from "./SpectateView";
import type { SpectateWorkspacePanel, WorkspacePagePreset } from "./workspace-layout";

const RACING_LINE_PAGE = "racing-line";
const INSIGHTS_PAGE = "insights";
const TIMINGS_PAGE = "timings";
const TIME_LOSS_PAGE = "time-loss";

type ComparedLap = ReplaySession["comparison"]["lapA" | "lapB"];

const isOpponentLap = (lap: ComparedLap) => lap !== null && "kind" in lap;

/** The lap when the driver drove it, null for an opponent's. */
export const playerLap = (lap: ComparedLap) => (lap && !("kind" in lap) ? lap : null);

type PlayerLap = NonNullable<ReturnType<typeof playerLap>>;

const hasOpponent = ({ comparison }: ReplaySession) => isOpponentLap(comparison.lapA) || isOpponentLap(comparison.lapB);

function useTelemetryPanel({ pair, controller, cornerFocus, telemetryOpen, onTelemetryOpenChange }: SpectateViewProps): SpectateWorkspacePanel {
  const [headerControls, setHeaderControls] = useState<HTMLDivElement | null>(null);
  return {
    id: pair.b === null ? "replay-telemetry-panel" : "spectate-telemetry-panel", label: m.spectate_telemetry(), open: telemetryOpen, toggle: onTelemetryOpenChange, collapseOnNarrow: true, grow: pair.b === null ? 1.5 : undefined,
    headerControls: <div ref={setHeaderControls} className="shrink-0 pr-3" />,
    content: <SpectateTelemetryPanel pair={pair} controller={controller} headerTarget={headerControls} cornerFocus={cornerFocus} />,
  };
}

/** An opponent's lap on its own has no car or data values to show. */
function useCarPanels({ pair, controller, carPanelOpen, onCarPanelOpenChange }: SpectateViewProps): SpectateWorkspacePanel[] {
  const single = pair.b === null;
  const [dataOpen, setDataOpen] = useLocalStorage(single ? "replay-data-open" : "spectate-data-open", single);
  if (single && hasOpponent(pair)) return [];
  return [
    {
      id: single ? "replay-car-panel" : "spectate-2d-panel", label: "Car layout", open: carPanelOpen, width: 384, toggle: onCarPanelOpenChange,
      content: <SpectateCarPanel pair={pair} controller={controller} />,
    },
    {
      id: single ? "replay-data-panel" : "spectate-data-panel", label: m.analyse_tab_data(), open: dataOpen, width: 384, toggle: setDataOpen,
      content: <div className="h-full overflow-y-auto"><SpectateDataPanel pair={pair} controller={controller} /></div>,
    },
  ];
}

function useSegmentsPanel({ pair, controller, segments }: SpectateViewProps): SpectateWorkspacePanel[] {
  const [open, setOpen] = useLocalStorage("replay-segments-open", false);
  if (pair.b !== null) return [];
  return [{
    id: "replay-segments-panel", label: m.overlay_segments(), open, width: 288, toggle: setOpen,
    content: <ReplaySegmentsPanel lap={pair.a} controller={controller} segments={segments} />,
  }];
}

/** The racing line panel with its own page; picking that page asks the scene for the driver's line. */
function useRacingLine({ pair, controller, segments }: SpectateViewProps) {
  const [open, setOpen] = useLocalStorage("replay-racing-line-open", false);
  const supported = pair.b === null && !hasOpponent(pair) && (RACING_LINE_GAMES as readonly string[]).includes(pair.gameId);
  const pagePresets: readonly WorkspacePagePreset[] = useMemo(() => supported ? [{ id: RACING_LINE_PAGE, label: m.overlay_racing_line(), docked: ["replay-racing-line-panel"] }] : [], [supported]);
  const [personalLineRequest, setPersonalLineRequest] = useState(0);
  const onPageSelected = useCallback((presetId: string | undefined) => { if (presetId === RACING_LINE_PAGE) setPersonalLineRequest((count) => count + 1); }, []);
  const racingLinePanels: SpectateWorkspacePanel[] = supported ? [{
    id: "replay-racing-line-panel", label: m.overlay_racing_line(), open, width: 416, toggle: setOpen,
    content: <RacingLinePanel pair={pair} controller={controller} segments={segments} />,
  }] : [];
  return { racingLinePanels, pagePresets, personalLineRequest, onPageSelected };
}

function useTimeLossPanel({ pair, controller }: SpectateViewProps): SpectateWorkspacePanel[] {
  const { TimeLossPanel } = useReplayHost();
  const single = pair.b === null;
  const [open, setOpen] = useLocalStorage(single ? "replay-time-loss-open" : "spectate-time-loss-open", false);
  const playback = useMemo(() => ({ getTime: () => controller.getSnapshot().a?.time ?? null, subscribe: controller.subscribe, seek: controller.scrub }), [controller]);
  const lap = hasOpponent(pair) ? null : playerLap(pair.comparison.lapA);
  if (!lap) return [];
  return [{
    id: single ? "replay-time-loss-panel" : "spectate-time-loss-panel", label: m.time_loss_title(), open, width: 416, toggle: setOpen, defaultDocked: false,
    content: <TimeLossPanel gameId={pair.gameId} lap={lap} reference={playerLap(pair.comparison.lapB)} playback={playback} />,
  }];
}

function useInsightsPanel({ pair, controller, loading }: SpectateViewProps): SpectateWorkspacePanel[] {
  const single = pair.b === null;
  const [open, setOpen] = useLocalStorage(single ? "replay-insights-open" : "spectate-insights-open", false);
  if (hasOpponent(pair)) return [];
  return [{
    id: single ? "replay-insights-panel" : "spectate-insights-panel", label: m.analyse_tab_insights(), open, width: 384, toggle: setOpen,
    content: <SpectateInsightsPanel pair={pair} controller={controller} loading={loading} />,
  }];
}

const analysedLap = ({ id, lapNumber, lapTime }: PlayerLap) => ({ id, label: `${m.compare_lap_label()} ${lapNumber} (${formatLapTime(lapTime)})`, lapTime });

function useAiPanel({ pair, segments, chatKeyTerms, ai, aiOpen, onAiOpenChange, aiControlsTarget }: SpectateViewProps): SpectateWorkspacePanel[] {
  const { CompareAiPanel } = useReplayHost();
  if (hasOpponent(pair)) return [];
  const lapA = playerLap(pair.comparison.lapA);
  const lapB = playerLap(pair.comparison.lapB);
  const comparison = pair.b && lapA && lapB && (
    <CompareAiPanel panelOpen keyTerms={chatKeyTerms} headerTarget={aiControlsTarget ?? null} lapA={analysedLap(lapA)} lapB={analysedLap(lapB)}
      segments={segments.map(({ name, startFrac, endFrac }) => ({ name, startFrac, endFrac }))} />
  );
  const shared = { open: aiOpen, toggle: onAiOpenChange, pinned: true, content: <div className="h-full overflow-y-auto">{comparison || ai?.()}</div> };
  const single = pair.b === null;
  return [{ ...shared, id: single ? "replay-ai-panel" : "spectate-ai-panel", label: m.ai_chat_title(), width: 380, ownTitle: true, hostToggle: !single }];
}

/** The Overview of two columns, and pages for the panels that need their own. */
function useSessionPages(pair: ReplaySession): readonly WorkspacePagePreset[] {
  const single = pair.b === null;
  const opponent = hasOpponent(pair);
  return useMemo(() => {
    const page = (panels: readonly string[], stacks?: readonly (readonly string[])[]): WorkspacePagePreset => ({ id: CLASSIC_PRESET, label: m.spectate_dock_page_classic(), fitsRail: true, docked: panels, stacks });
    if (!single) {
      const overview = page(["spectate-telemetry-panel", "spectate-data-panel", "spectate-2d-panel"], [["spectate-telemetry-panel", "spectate-data-panel"]]);
      return opponent ? [overview] : [overview, { id: INSIGHTS_PAGE, label: m.analyse_tab_insights(), docked: ["spectate-insights-panel"] }];
    }
    const timings: WorkspacePagePreset = { id: TIMINGS_PAGE, label: m.replay_timings_page(), docked: ["replay-segments-panel"] };
    if (opponent) return [page(["replay-telemetry-panel"]), timings];
    return [
      page(["replay-telemetry-panel", "replay-car-panel", "replay-data-panel"], [["replay-telemetry-panel", "replay-car-panel"]]),
      timings,
      { id: TIME_LOSS_PAGE, label: m.time_loss_title(), docked: ["replay-time-loss-panel"] },
      { id: INSIGHTS_PAGE, label: m.analyse_tab_insights(), docked: ["replay-insights-panel"] },
    ];
  }, [single, opponent]);
}

/** The replay's panels in rail order, with the pages they add. */
export function useSpectatePanels(props: SpectateViewProps) {
  const { pair } = props;
  const telemetryPanel = useTelemetryPanel(props);
  const carPanels = useCarPanels(props);
  const segmentsPanel = useSegmentsPanel(props);
  const { racingLinePanels, pagePresets: racingLinePages, ...racingLinePage } = useRacingLine(props);
  const timeLossPanel = useTimeLossPanel(props);
  const insightsPanel = useInsightsPanel(props);
  const aiPanel = useAiPanel(props);
  const sessionPages = useSessionPages(pair);
  const pagePresets = useMemo(() => [...sessionPages, ...racingLinePages], [sessionPages, racingLinePages]);
  return { ...racingLinePage, pagePresets, panels: [telemetryPanel, ...carPanels, ...segmentsPanel, ...racingLinePanels, ...timeLossPanel, ...insightsPanel, ...aiPanel] };
}
