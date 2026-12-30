import type { TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
import { useCompareLineSpread } from "@raceiq/client-platform/hooks/laps";
import { useLocalStorage } from "@raceiq/client-platform/hooks/useLocalStorage";
import { useReplayHost } from "./host";
import { SpectateLineScore } from "./SpectateLineScore";
import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { SpectateScene } from "./SpectateScene";
import { SpectateOverview } from "./SpectateOverview";
import { SpectateInputs } from "./SpectateInputs";
import { SpectatePlayback } from "./SpectatePlayback";
import type { ReplayPartsLoading, ReplaySession, SpectateController, SpectateSegment } from "@raceiq/lap-replay-contracts";
import type { TrackMapBoundaries } from "../contracts/host";
import { availableSpectateFocusModes, buildSpectateFocus, FOCUS_MODES, type SpectateFocusMode } from "./spectate-focus";
import { SpectateFocusToolbar } from "./SpectateFocusToolbar";
import { SpectateWorkspace } from "./SpectateWorkspace"
import { workspaceLook } from "./workspace-look";
import { useSceneMode } from "./useSceneMode";
import { playerLap, useSpectatePanels } from "./useSpectatePanels";
import { CornerFocusProvider, type CornerFocusController } from "@raceiq/client-platform/stores/corner-focus";
import type { ReplayField } from "./replay-field-react";

const SAVED_FOCUS_MODES = FOCUS_MODES.map(({ mode }) => mode);

export interface SpectateViewProps {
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
  ai?: () => ReactNode;
  onSceneSettled?: () => void;
  cornerFocus: CornerFocusController;
  chatKeyTerms?: string[];
  /** Where the AI chat puts its own buttons, on a page that shows them beside its toggle. */
  aiControlsTarget?: HTMLDivElement | null;
  /** More laps of the same car and track. Comparison replays only. */
  field?: ReplayField;
  /** Present when the lap loads in parts. */
  loading?: ReplayPartsLoading;
}

/** Publishes the height of the inputs strip on the scene, whose overlays stay clear of it. */
function useInputsHeight() {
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
  return view;
}

function useClearOnEscape(cornerFocus: CornerFocusController) {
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
}

export function SpectateView(props: SpectateViewProps) {
  const { customPages } = useReplayHost();
  const { pair, controller, outline, trackProjection, segments, trackBoundaries, panelHeaderTarget, onSceneSettled, cornerFocus, field, loading } = props;
  const single = pair.b === null;
  const lapA = playerLap(pair.comparison.lapA);
  const lapB = playerLap(pair.comparison.lapB);
  const [focusMode, setFocusMode] = useSceneMode<SpectateFocusMode>("spectate-focus-mode", "inputs", SAVED_FOCUS_MODES);
  const availableModes = useMemo(() => availableSpectateFocusModes(pair), [pair]);
  const effectiveFocusMode = availableModes.includes(focusMode) ? focusMode : "inputs";
  const focus = useMemo(() => buildSpectateFocus(pair, effectiveFocusMode), [pair, effectiveFocusMode]);
  const [inputWall, setInputWall] = useLocalStorage("spectate-input-wall", true);
  const { panels, pagePresets, onPageSelected, personalLineRequest } = useSpectatePanels(props);
  const view = useInputsHeight();
  useClearOnEscape(cornerFocus);
  return (
    <CornerFocusProvider value={cornerFocus}>
      <SpectateWorkspace customizable={customPages} storageKey={single ? "replay-panel-width" : "spectate-panel-width"} panelHeaderTarget={panelHeaderTarget} dock={{ pair, controller, segments }} pagePresets={pagePresets} onPageSelected={onPageSelected} panels={panels}>
        <div ref={view} className={workspaceLook.scene}>
          <div className="relative min-h-0 flex-1 overflow-hidden">
          <SpectateScene pair={pair} controller={controller} outline={outline} trackProjection={trackProjection} trackBoundaries={trackBoundaries} focus={focus} inputWall={inputWall} onSceneSettled={onSceneSettled} fieldStore={field?.store} personalLineRequest={personalLineRequest}
            overview={<SpectateOverview pair={pair} controller={controller} outline={outline} segments={segments} focus={focus} cornerFocus={cornerFocus} field={field} />} />
          <SpectateFocusToolbar focus={focus} onChange={setFocusMode} availableModes={availableModes} single={single} inputWall={inputWall} onInputWallChange={setInputWall} />
          {pair.b && lapA && lapB && <ComparisonLineScore pair={pair} controller={controller} lapAId={lapA.id} lapBId={lapB.id} />}
          </div>
          <SpectateInputs pair={pair} controller={controller} />
        </div>
        <SpectatePlayback controller={controller} pair={pair} field={field} loading={loading} />
      </SpectateWorkspace>
    </CornerFocusProvider>
  );
}

function ComparisonLineScore({ pair, controller, lapAId, lapBId }: { pair: ReplaySession; controller: SpectateController; lapAId: number; lapBId: number }) {
  const { data } = useCompareLineSpread(pair.gameId, [lapAId, lapBId]);
  return <SpectateLineScore trace={data} pair={pair} controller={controller} />;
}
