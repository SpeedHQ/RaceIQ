import { createContext, type ReactNode, useContext, useMemo, useState } from "react";

interface PopupPlacement {
  container: HTMLElement | null | undefined;
  collisionBoundary: HTMLElement | "clipping-ancestors";
}

const PopupPlacementContext = createContext<PopupPlacement>({ container: undefined, collisionBoundary: "clipping-ancestors" });

interface PopupBoundsRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Keeps every dialog, menu, select and tooltip opened by `children` inside `rect`, in CSS pixels of the web view.
 * Use it where one web view spans several monitors and its own edges are not those of a screen.
 */
export function PopupBounds({ rect, children }: { rect: PopupBoundsRect; children: ReactNode }) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const placement = useMemo<PopupPlacement>(() => ({ container: element, collisionBoundary: element ?? "clipping-ancestors" }), [element]);
  return (
    <PopupPlacementContext.Provider value={placement}>
      {children}
      {/* Containment makes `fixed` popups and their percentage sizes relative to this element instead of the web view. */}
      <div
        ref={setElement}
        data-slot="popup-bounds"
        className="pointer-events-none fixed z-50 *:pointer-events-auto"
        style={{ ...rect, contain: "layout paint" }}
      />
    </PopupPlacementContext.Provider>
  );
}

/** Base UI exposes a nested popup to assistive technology only while it stays inside its parent's portal. */
export function NestedPopupBounds({ children }: { children: ReactNode }) {
  const { collisionBoundary } = useContext(PopupPlacementContext);
  const placement = useMemo<PopupPlacement>(() => ({ container: undefined, collisionBoundary }), [collisionBoundary]);
  return <PopupPlacementContext.Provider value={placement}>{children}</PopupPlacementContext.Provider>;
}

export function usePopupPlacement(): PopupPlacement & { bounded: boolean } {
  const placement = useContext(PopupPlacementContext);
  return { ...placement, bounded: placement.collisionBoundary !== "clipping-ancestors" };
}
