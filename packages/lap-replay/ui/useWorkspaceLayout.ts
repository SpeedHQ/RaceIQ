import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePanelLayout } from "@raceiq/client-platform/hooks/settings";
import type { ReplayPanelLayout, ReplayPanelPage } from "@raceiq/shared/platform/runtime/display-settings";
import { adoptNewPresets, resetPanelLayout, withActivePage } from "./panel-dock";
import { parseLayout, readLocalLayout, removeLocalLayout, writeLocalLayout, type SpectateWorkspacePanel, type WorkspacePagePreset } from "./workspace-layout";

/** Desktop layout lives in host settings, mirrored in a browser cache so first paint already has it. */
export function useWorkspaceLayout({ storageKey, defaultLayout, panels, pagePresets }: {
  storageKey: string;
  defaultLayout: ReplayPanelLayout;
  panels: readonly SpectateWorkspacePanel[];
  pagePresets: readonly WorkspacePagePreset[];
}) {
  const { layout: savedLayout, loaded: savedLoaded, save: saveLayout } = usePanelLayout(storageKey);
  const desktopCacheKey = `${storageKey}-desktop`;
  const [desktopLayout, setDesktopLayout] = useState<ReplayPanelLayout>(() => parseLayout(readLocalLayout(desktopCacheKey), panels) ?? defaultLayout);
  const desktopRef = useRef(desktopLayout);
  const loadedKey = useRef<string | null>(null);
  /** Set while a page is being edited; layout changes are not saved until the edit ends. */
  const editSnapshot = useRef<{ restore: ReplayPanelLayout; baseline: ReplayPanelLayout } | null>(null);
  const panelsRef = useRef(panels);
  panelsRef.current = panels;

  const commitDesktop = useCallback((next: ReplayPanelLayout) => {
    writeLocalLayout(desktopCacheKey, next);
    if (loadedKey.current === storageKey) saveLayout(next);
  }, [desktopCacheKey, storageKey, saveLayout]);
  const applyDesktop = useCallback((next: ReplayPanelLayout, commit = true) => {
    desktopRef.current = next;
    setDesktopLayout(next);
    if (commit && !editSnapshot.current) commitDesktop(next);
  }, [commitDesktop]);
  const persistLayout = useCallback((next: ReplayPanelPage, commit = true) => {
    applyDesktop(withActivePage(desktopRef.current, pagePresets, next), commit);
  }, [applyDesktop, pagePresets]);
  // Pointer drags update the layout live and save once on release.
  const flushLayout = () => {
    if (!editSnapshot.current) commitDesktop(desktopRef.current);
  };
  const resetLayout = () => {
    // Removed first, so neither old copy can come back when the browser refuses the write that follows.
    removeLocalLayout(storageKey);
    removeLocalLayout(desktopCacheKey);
    applyDesktop(resetPanelLayout(desktopRef.current));
  };

  useLayoutEffect(() => {
    if (!savedLoaded || loadedKey.current === storageKey) return;
    loadedKey.current = storageKey;
    const saved = parseLayout(savedLayout, panelsRef.current);
    // Without a saved layout, adopt this browser's cache or the layout stored before layouts lived in settings.
    const next = saved ?? parseLayout(readLocalLayout(desktopCacheKey), panelsRef.current) ?? parseLayout(readLocalLayout(storageKey), panelsRef.current) ?? defaultLayout;
    if (saved) writeLocalLayout(desktopCacheKey, saved);
    else if (next !== defaultLayout) commitDesktop(next);
    applyDesktop(next, false);
  }, [savedLoaded, savedLayout, storageKey, desktopCacheKey, defaultLayout, commitDesktop, applyDesktop]);
  useLayoutEffect(() => {
    if (loadedKey.current !== storageKey) return;
    const adopted = adoptNewPresets(desktopRef.current, pagePresets);
    if (adopted !== desktopRef.current) applyDesktop(adopted);
  }, [desktopLayout, pagePresets, storageKey, applyDesktop]);

  return { loaded: savedLoaded, desktopLayout, desktopRef, editSnapshot, panelsRef, commitDesktop, applyDesktop, persistLayout, flushLayout, resetLayout };
}
export type WorkspaceLayoutStore = ReturnType<typeof useWorkspaceLayout>;

export function useDockHidden(storageKey: string) {
  const dockHiddenKey = `${storageKey}-dock-hidden`;
  const [dockHidden, setDockHiddenState] = useState(() => readLocalLayout(dockHiddenKey) === true);
  const setDockHidden = (hidden: boolean) => {
    setDockHiddenState(hidden);
    writeLocalLayout(dockHiddenKey, hidden);
  };
  return [dockHidden, setDockHidden] as const;
}

export function useWorkspaceViewport() {
  const root = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState(() => typeof window === "undefined" ? 1024 : window.innerWidth);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  useEffect(() => {
    const update = () => {
      const next = window.innerWidth;
      setViewport(next);
      setWorkspaceWidth(root.current?.clientWidth || next);
    };
    const observer = new ResizeObserver(update);
    if (root.current) observer.observe(root.current);
    window.addEventListener("resize", update);
    update();
    return () => { observer.disconnect(); window.removeEventListener("resize", update); };
  }, []);
  return { root, narrow: viewport <= 800, available: workspaceWidth || viewport };
}
