import { formatLapTime } from "@raceiq/client-platform/format/format";
import { useLocalStorage } from "@raceiq/client-platform/hooks/useLocalStorage";
import { m } from "@raceiq/client-platform/messages";
import type { ReplaySession } from "@raceiq/lap-replay-contracts";
import { RACING_LINE_GAMES } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { useCallback, useMemo, useState } from "react";
import { useReplayHost } from "./host";
import { RacingLinePanel } from "./racing-line/RacingLinePanel";
import { ReplaySegmentsPanel } from "./ReplaySegmentsPanel";
import { SpectateCarPanel } from "./SpectateCarPanel";
import { SpectateDataPanel } from "./SpectateDataPanel";
import { SpectateInsightsPanel } from "./SpectateInsightsPanel";
import { SpectateTelemetryPanel } from "./SpectateTelemetryPanel";
import type { SpectateViewProps } from "./SpectateView";
import type { SpectateWorkspacePanel, WorkspacePagePreset } from "./workspace-layout";

const RACING_LINE_PAGE = "racing-line";

type ComparedLap = ReplaySession["comparison"]["lapA" | "lapB"];

const isOpponentLap = (lap: ComparedLap) => lap !== null && "kind" in lap;

/** The lap when the driver drove it, null for an opponent's. */
export const playerLap = (lap: ComparedLap) => (lap && !("kind" in lap) ? lap : null);

type PlayerLap = NonNullable<ReturnType<typeof playerLap>>;

const hasOpponent = ({ comparison }: ReplaySession) => isOpponentLap(comparison.lapA) || isOpponentLap(comparison.lapB);

type PanelProps = Omit<SpectateViewProps, "look">;

function useTelemetryPanel({ pair, controller, cornerFocus, telemetryOpen, onTelemetryOpenChange }: PanelProps): SpectateWorkspacePanel {
  const [headerControls, setHeaderControls] = useState<HTMLDivElement | null>(null);
  return {
    id: pair.b === null ? "replay-telemetry-panel" : "spectate-telemetry-panel", label: m.spectate_telemetry(), open: telemetryOpen, toggle: onTelemetryOpenChange, collapseOnNarrow: true,
    headerControls: <div ref={setHeaderControls} className="shrink-0 pr-3" />,
    content: <SpectateTelemetryPanel pair={pair} controller={controller} headerTarget={headerControls} cornerFocus={cornerFocus} />,
  };
}

/** An opponent's lap on its own has no car or data values to show. */
function useCarPanels({ pair, controller, carPanelOpen, onCarPanelOpenChange }: PanelProps): SpectateWorkspacePanel[] {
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

function useSegmentsPanel({ pair, controller, segments }: PanelProps): SpectateWorkspacePanel[] {
  const [open, setOpen] = useLocalStorage("replay-segments-open", false);
  if (pair.b !== null) return [];
  return [{
    id: "replay-segments-panel", label: m.overlay_segments(), open, width: 288, toggle: setOpen,
    content: <ReplaySegmentsPanel lap={pair.a} controller={controller} segments={segments} />,
  }];
}

/** The racing line panel with its own page; picking that page asks the scene for the driver's line. */
function useRacingLine({ pair, controller, segments }: PanelProps) {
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

function useTimeLossPanel({ pair, controller }: PanelProps): SpectateWorkspacePanel[] {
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

function useInsightsPanel({ pair, controller, loading }: PanelProps): SpectateWorkspacePanel[] {
  const single = pair.b === null;
  const [open, setOpen] = useLocalStorage(single ? "replay-insights-open" : "spectate-insights-open", false);
  if (hasOpponent(pair)) return [];
  return [{
    id: single ? "replay-insights-panel" : "spectate-insights-panel", label: m.analyse_tab_insights(), open, width: 384, toggle: setOpen,
    content: <SpectateInsightsPanel pair={pair} controller={controller} loading={loading} />,
  }];
}

const analysedLap = ({ id, lapNumber, lapTime }: PlayerLap) => ({ id, label: `${m.compare_lap_label()} ${lapNumber} (${formatLapTime(lapTime)})`, lapTime });

function useAiPanel({ pair, segments, chatKeyTerms, ai, aiOpen, onAiOpenChange }: PanelProps): SpectateWorkspacePanel[] {
  const { CompareAiPanel } = useReplayHost();
  const [headerControls, setHeaderControls] = useState<HTMLDivElement | null>(null);
  if (hasOpponent(pair)) return [];
  const lapA = playerLap(pair.comparison.lapA);
  const lapB = playerLap(pair.comparison.lapB);
  const comparison = pair.b && lapA && lapB && (
    <CompareAiPanel panelOpen keyTerms={chatKeyTerms} headerTarget={headerControls} lapA={analysedLap(lapA)} lapB={analysedLap(lapB)}
      segments={segments.map(({ name, startFrac, endFrac }) => ({ name, startFrac, endFrac }))} />
  );
  const shared = { open: aiOpen, toggle: onAiOpenChange, pinned: true, content: <div className="h-full overflow-y-auto">{comparison || ai?.()}</div> };
  if (pair.b === null) return [{ ...shared, id: "replay-ai-panel", label: m.ai_chat_title(), width: 380, ownTitle: true }];
  return [{ ...shared, id: "spectate-ai-panel", label: m.label_ai_analysis(), headerControls: <div ref={setHeaderControls} className="shrink-0 pr-3" /> }];
}

/** The replay's panels in rail order, with the pages they add. */
export function useSpectatePanels(props: PanelProps) {
  const telemetryPanel = useTelemetryPanel(props);
  const carPanels = useCarPanels(props);
  const segmentsPanel = useSegmentsPanel(props);
  const { racingLinePanels, ...racingLinePage } = useRacingLine(props);
  const timeLossPanel = useTimeLossPanel(props);
  const insightsPanel = useInsightsPanel(props);
  const aiPanel = useAiPanel(props);
  return { ...racingLinePage, panels: [telemetryPanel, ...carPanels, ...segmentsPanel, ...racingLinePanels, ...timeLossPanel, ...insightsPanel, ...aiPanel] };
}
