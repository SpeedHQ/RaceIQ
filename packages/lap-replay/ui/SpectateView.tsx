import type { TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
import { useReplayHost } from "./host";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { useCompareLineSpread } from "@raceiq/client-platform/hooks/laps";
import { useLocalStorage } from "@raceiq/client-platform/hooks/useLocalStorage";
import { m } from "@raceiq/client-platform/messages";
import { SpectateLineScore } from "./SpectateLineScore";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { SpectateScene } from "./SpectateScene";
import { SpectateTelemetryPanel } from "./SpectateTelemetryPanel";
import { SpectateCarPanel } from "./SpectateCarPanel";
import { SpectateOverview } from "./SpectateOverview";
import { SpectateInputs } from "./SpectateInputs";
import { SpectatePlayback } from "./SpectatePlayback";
import type { ReplayPartsLoading, ReplaySession, SpectateController, SpectateSegment } from "@raceiq/lap-replay-contracts";
import type { TrackMapBoundaries } from "../contracts/host";
import { availableSpectateFocusModes, buildSpectateFocus, FOCUS_MODES, type SpectateFocusMode } from "./spectate-focus";
import { SpectateFocusToolbar } from "./SpectateFocusToolbar";
import { SpectateDataPanel } from "./SpectateDataPanel";
import { ReplaySegmentsPanel } from "./ReplaySegmentsPanel";
import { RacingLinePanel } from "./racing-line/RacingLinePanel";
import { RACING_LINE_GAMES } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { SpectateInsightsPanel } from "./SpectateInsightsPanel";
import { SpectateWorkspace, type WorkspacePagePreset } from "./SpectateWorkspace"
import { useSceneMode } from "./useSceneMode";
import { CornerFocusProvider, type CornerFocusController } from "@raceiq/client-platform/stores/corner-focus";
import type { ReplayField } from "./replay-field-react";

const SAVED_FOCUS_MODES = FOCUS_MODES.map(({ mode }) => mode);
const RACING_LINE_PAGE = "racing-line";
export function SpectateView({
  pair,
  controller,
  outline,
  trackProjection,
  segments,
  trackBoundaries,
  aiOpen,
  telemetryOpen,
  carPanelOpen,
  onTelemetryOpenChange,
  onCarPanelOpenChange,
  panelHeaderTarget,
  onAiOpenChange,
  ai,
  onSceneSettled,
  cornerFocus,
  chatKeyTerms,
  field,
  loading,
  children,
}: {
  pair: ReplaySession;
  controller: SpectateController;
  outline: readonly { x: number; z: number }[] | null;
  trackProjection?: TrackProjection | null;
  segments: readonly SpectateSegment[];
  trackBoundaries?: TrackMapBoundaries | null;
  aiOpen: boolean;
  telemetryOpen: boolean;
  carPanelOpen: boolean;
  onTelemetryOpenChange: (open: boolean) => void;
  onCarPanelOpenChange: (open: boolean) => void;
  panelHeaderTarget: HTMLDivElement | null;
  onAiOpenChange: (open: boolean) => void;
  ai?: (headerTarget: HTMLDivElement | null) => ReactNode;
  onSceneSettled?: () => void;
  cornerFocus: CornerFocusController;
  chatKeyTerms?: string[];
  /** More laps of the same car and track. Comparison replays only. */
  field?: ReplayField;
  /** Present when the lap loads in parts. */
  loading?: ReplayPartsLoading;
  /** Shown above the workspace; its corner links play in this replay. */
  children?: ReactNode;
}) {
const { CompareAiPanel, TimeLossPanel } = useReplayHost(); const single = pair.b === null;
const playerLapA = pair.comparison.lapA && !("kind" in pair.comparison.lapA) ? pair.comparison.lapA : null;
const playerLapB = pair.comparison.lapB && !("kind" in pair.comparison.lapB) ? pair.comparison.lapB : null;
const opponentPair = pair.comparison.lapA !== null && "kind" in pair.comparison.lapA || pair.comparison.lapB !== null && "kind" in pair.comparison.lapB;
const opponentReplay = single && opponentPair;
const [focusMode, setFocusMode] = useSceneMode<SpectateFocusMode>("spectate-focus-mode", "inputs", SAVED_FOCUS_MODES);
const availableModes = useMemo(() => availableSpectateFocusModes(pair), [pair]);
const effectiveFocusMode = availableModes.includes(focusMode) ? focusMode : "inputs";
const focus = useMemo(() => buildSpectateFocus(pair, effectiveFocusMode), [pair, effectiveFocusMode]);
const [inputWall, setInputWall] = useLocalStorage("spectate-input-wall", true);
const [telemetryHeaderControls, setTelemetryHeaderControls] = useState<HTMLDivElement | null>(null);
const [aiHeaderControls, setAiHeaderControls] = useState<HTMLDivElement | null>(null);
const [dataOpen, setDataOpen] = useLocalStorage(single ? "replay-data-open" : "spectate-data-open", single);
const [insightsOpen, setInsightsOpen] = useLocalStorage(single ? "replay-insights-open" : "spectate-insights-open", false);
const [segmentsOpen, setSegmentsOpen] = useLocalStorage("replay-segments-open", false);
const [racingLineOpen, setRacingLineOpen] = useLocalStorage("replay-racing-line-open", false);
const racingLineSupported = single && !opponentPair && (RACING_LINE_GAMES as readonly string[]).includes(pair.gameId);
const racingLinePages: readonly WorkspacePagePreset[] = useMemo(() => racingLineSupported ? [{ id: RACING_LINE_PAGE, label: m.overlay_racing_line(), docked: ["replay-racing-line-panel"] }] : [], [racingLineSupported]);
const [personalLineRequest, setPersonalLineRequest] = useState(0);
const onPageSelected = useCallback((presetId: string | undefined) => { if (presetId === RACING_LINE_PAGE) setPersonalLineRequest((count) => count + 1); }, []);
const [timeLossOpen, setTimeLossOpen] = useLocalStorage(single ? "replay-time-loss-open" : "spectate-time-loss-open", false);
const timeLossLap = opponentPair ? null : playerLapA;
const playback = useMemo(() => ({ getTime: () => controller.getSnapshot().a?.time ?? null, subscribe: controller.subscribe, seek: controller.scrub }), [controller]);
const view = useRef<HTMLDivElement>(null);
useLayoutEffect(() => {
  const root = view.current;
  const inputs = root?.querySelector<HTMLElement>("[data-spectate-inputs]");
  if (!root || !inputs) return;
  let height = -1;
  const measure = () => {
    const nextHeight = inputs.offsetHeight;
    if (nextHeight === height) return;
    height = nextHeight;
    root.style.setProperty("--spectate-inputs-height", `${height}px`);
  };
  const observer = new ResizeObserver(measure);
  observer.observe(inputs);
  measure();
  return () => observer.disconnect();
}, []);
useEffect(() => {
  if (!cornerFocus.active) return;
  const handleEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    const target = event.target;
    if (target instanceof Element && target.closest('[role="dialog"], [role="alertdialog"]')) return;
    cornerFocus.clear();
  };
  window.addEventListener("keydown", handleEscape, true);
  return () => window.removeEventListener("keydown", handleEscape, true);
}, [cornerFocus.active, cornerFocus.clear]);
return (
  <CornerFocusProvider value={cornerFocus}>
  {children}
  <SpectateWorkspace storageKey={single ? "replay-panel-width" : "spectate-panel-width"} panelHeaderTarget={panelHeaderTarget} dock={{ pair, controller, segments }} pagePresets={racingLinePages} onPageSelected={onPageSelected} panels={[
    { id: single ? "replay-telemetry-panel" : "spectate-telemetry-panel", label: m.spectate_telemetry(), open: telemetryOpen, toggle: onTelemetryOpenChange, collapseOnNarrow: true,
      headerControls: <div ref={setTelemetryHeaderControls} className="shrink-0 pr-3" />,
      content: <SpectateTelemetryPanel pair={pair} controller={controller} headerTarget={telemetryHeaderControls} cornerFocus={cornerFocus} /> },
    ...(!opponentReplay ? [{ id: single ? "replay-car-panel" : "spectate-2d-panel", label: "Car layout", open: carPanelOpen, width: 384, toggle: onCarPanelOpenChange,
      content: <SpectateCarPanel pair={pair} controller={controller} /> },
    { id: single ? "replay-data-panel" : "spectate-data-panel", label: m.analyse_tab_data(), open: dataOpen, width: 384, toggle: setDataOpen,
      content: <div className="h-full overflow-y-auto"><SpectateDataPanel pair={pair} controller={controller} /></div> }] : []),
    ...(single ? [{ id: "replay-segments-panel", label: m.overlay_segments(), open: segmentsOpen, width: 288, toggle: setSegmentsOpen,
      content: <ReplaySegmentsPanel lap={pair.a} controller={controller} segments={segments} /> }] : []),
    ...(racingLineSupported ? [{ id: "replay-racing-line-panel", label: m.overlay_racing_line(), open: racingLineOpen, width: 416, toggle: setRacingLineOpen,
      content: <RacingLinePanel pair={pair} controller={controller} segments={segments} /> }] : []),
    ...(timeLossLap ? [{ id: single ? "replay-time-loss-panel" : "spectate-time-loss-panel", label: m.time_loss_title(), open: timeLossOpen, width: 416, toggle: setTimeLossOpen, defaultDocked: false,
      content: <TimeLossPanel gameId={pair.gameId} lap={timeLossLap} reference={playerLapB} playback={playback} /> }] : []),
    ...(!opponentPair ? [{ id: single ? "replay-insights-panel" : "spectate-insights-panel", label: m.analyse_tab_insights(), open: insightsOpen, width: 384, toggle: setInsightsOpen,
      content: <SpectateInsightsPanel pair={pair} controller={controller} loading={loading} /> }] : []),
    ...(!opponentPair ? [{ id: single ? "replay-ai-panel" : "spectate-ai-panel", label: single ? m.ai_chat_title() : m.label_ai_analysis(), open: aiOpen, ...(single && { width: 380 }), toggle: onAiOpenChange, pinned: true,
      headerControls: <div ref={setAiHeaderControls} className="shrink-0 pr-3" />,
      content: <div className="h-full overflow-y-auto">{playerLapA && playerLapB && pair.b ? <CompareAiPanel panelOpen keyTerms={chatKeyTerms} headerTarget={aiHeaderControls}
        lapA={{ id: playerLapA.id, label: `${m.compare_lap_label()} ${playerLapA.lapNumber} (${formatLapTime(playerLapA.lapTime)})`, lapTime: playerLapA.lapTime }}
        lapB={{ id: playerLapB.id, label: `${m.compare_lap_label()} ${playerLapB.lapNumber} (${formatLapTime(playerLapB.lapTime)})`, lapTime: playerLapB.lapTime }}
        segments={segments.map(({ name, startFrac, endFrac }) => ({ name, startFrac, endFrac }))} /> : ai?.(aiHeaderControls)}</div> }] : []),
  ]}>
    <div ref={view} className="@container/scene relative flex min-h-0 flex-1 flex-col overflow-hidden max-sm:has-[[data-spectate-overview]]:min-h-[calc(var(--spectate-inputs-height,8rem)+28rem)]">
      <div className="relative min-h-0 flex-1 overflow-hidden">
      <SpectateScene pair={pair} controller={controller} outline={outline} trackProjection={trackProjection} trackBoundaries={trackBoundaries} focus={focus} inputWall={inputWall} onSceneSettled={onSceneSettled} fieldStore={field?.store} personalLineRequest={personalLineRequest}
        overview={<SpectateOverview pair={pair} controller={controller} outline={outline} segments={segments} focus={focus} cornerFocus={cornerFocus} field={field} />} />
      <SpectateFocusToolbar focus={focus} onChange={setFocusMode} availableModes={availableModes} single={single} inputWall={inputWall} onInputWallChange={setInputWall} />
      {pair.b && playerLapA && playerLapB && <ComparisonLineScore pair={pair} controller={controller} lapAId={playerLapA.id} lapBId={playerLapB.id} />}
      </div>
      <SpectateInputs pair={pair} controller={controller} />
    </div>
    <SpectatePlayback controller={controller} pair={pair} field={field} loading={loading} />
  </SpectateWorkspace>
  </CornerFocusProvider>
); }
function ComparisonLineScore({ pair, controller, lapAId, lapBId }: { pair: ReplaySession; controller: SpectateController; lapAId: number; lapBId: number }) {
  const { data } = useCompareLineSpread(pair.gameId, [lapAId, lapBId]);
  return <SpectateLineScore trace={data} pair={pair} controller={controller} />;
}
