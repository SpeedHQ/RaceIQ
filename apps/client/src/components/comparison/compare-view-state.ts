import { useLapReplayParts } from "@raceiq/client-platform/hooks/replay-parts";
import { useLocalStorage } from "@raceiq/client-platform/hooks/useLocalStorage";
import type { CompareBodyView } from "@raceiq/client-platform/routes/game-routes";
import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import type { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { COMPARE_MAP_DEFAULT_WIDTH, clampCompareMapWidth } from "@/lib/comparison-layout";
import type { CompareSelection } from "./compare-selection";

function usePanelOpen(key: string) {
  const [open, setOpen] = useState(() => {
    try {
      const stored = localStorage.getItem(key);
      if (stored === "true" || stored === "false") return stored === "true";
    } catch {
      /* Storage may be unavailable. */
    }
    return typeof window === "undefined" || window.innerWidth > 800;
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, String(open));
    } catch {
      /* Keep panels usable when storage is unavailable. */
    }
  }, [key, open]);
  return [open, setOpen] as const;
}

export function useSpectatePanels() {
  const [telemetryOpen, onTelemetryOpenChange] = usePanelOpen("spectate-telemetry-open");
  const [carPanelOpen, onCarPanelOpenChange] = usePanelOpen("spectate-car-panel-open");
  return { telemetryOpen, onTelemetryOpenChange, carPanelOpen, onCarPanelOpenChange };
}

/** The Focus View stays mounted once it has been opened. */
export function useCompareBodyView(bodyView: CompareBodyView, navigate: ReturnType<typeof useNavigate>, continueInSpectate: () => void) {
  const compareActive = bodyView === "compare";
  const [visitedCompare, setVisitedCompare] = useState(compareActive);
  useEffect(() => {
    if (compareActive) setVisitedCompare(true);
  }, [compareActive]);
  const changeBodyView = useCallback((next: CompareBodyView) => {
    if (next === "spectate") continueInSpectate();
    void navigate({
      search: (previous: Record<string, unknown>) => ({ ...previous, view: next }) as never,
      resetScroll: false,
    });
  }, [navigate, continueInSpectate]);
  return { compareActive, mountCompare: compareActive || visitedCompare, changeBodyView };
}

export function useAiPanelOpen(openedByLink: boolean) {
  const [aiPanelOpen, setAiPanelOpen] = useState<boolean>(() => {
    if (openedByLink) return true;
    try {
      return localStorage.getItem("compare-ai-panel-open") === "1";
    } catch {
      return false;
    }
  });
  const toggleAiPanel = useCallback(() => {
    setAiPanelOpen((v) => {
      const next = !v;
      try {
        localStorage.setItem("compare-ai-panel-open", next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);
  return { aiPanelOpen, toggleAiPanel };
}

/** The replay parts of both laps, loaded from the first moment a view shows them. */
export function useComparisonReplays({ comparisonLapAId, comparisonLapBId }: CompareSelection, shown: boolean) {
  const [replaysRequested, setReplaysRequested] = useState(false);
  const requestReplays = useCallback(() => setReplaysRequested(true), []);
  const needsReplays = replaysRequested || (comparisonLapAId !== null && comparisonLapBId !== null && shown);
  // Once asked for, a loaded lap stays for every view, also when only the other lap changes.
  useEffect(() => {
    if (needsReplays) requestReplays();
  }, [needsReplays, requestReplays]);
  const replays = {
    a: useLapReplayParts(needsReplays ? comparisonLapAId : null),
    b: useLapReplayParts(needsReplays ? comparisonLapBId : null),
  };
  return { replays, requestReplays };
}

const COLUMN_GAP = 14;
const MAP_SHARE = 5 / 14;

/** The width of the track map, which the driver can drag, within what the page has room for. */
export function useCompareMapLayout(aiPanelOpen: boolean, comparison: ComparisonData | undefined, mounted: boolean) {
  const containerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [savedWidth, setSavedWidth] = useLocalStorage("compare-left-column-width", COMPARE_MAP_DEFAULT_WIDTH);
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setContainerWidth(entry.contentRect.width);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [comparison, mounted]);
  const fitted = (width: number) => clampCompareMapWidth(width, containerWidth, aiPanelOpen);
  const measured = containerWidth > 0;
  const aiPanelWidth = Math.round(Math.min(310, (containerWidth || (typeof window === "undefined" ? 1024 : window.innerWidth)) * 0.88));
  const columnsWidth = containerWidth - COLUMN_GAP - (aiPanelOpen ? aiPanelWidth + COLUMN_GAP : 0);
  // The default width is saved on the first visit, so it means the driver has not chosen one.
  const requestedWidth = savedWidth === COMPARE_MAP_DEFAULT_WIDTH ? Math.round(columnsWidth * MAP_SHARE) : savedWidth;
  return {
    containerRef,
    dragRef,
    mapWidth: measured ? fitted(requestedWidth) : savedWidth,
    maxMapWidth: measured ? fitted(Number.MAX_SAFE_INTEGER) : COMPARE_MAP_DEFAULT_WIDTH,
    aiPanelWidth,
    resizeMap: (width: number) => setSavedWidth(fitted(width)),
  };
}

export type CompareMapLayout = ReturnType<typeof useCompareMapLayout>;
