/** Desktop right-panel arrangement. Mobile view keeps its own browser-local tab order. */
export interface ReplayPanelLayout {
  widths: Record<string, number>;
  railWidth: number | null;
  railPanels?: string[];
  order?: string[];
  /** Panels sharing one column, top to bottom. */
  stacks?: string[][];
  /** Relative heights of stacked panels within their column. */
  heights?: Record<string, number>;
  /** Panels in the dock, docked or collapsed to a tab. Absent on layouts saved before the dock was editable. */
  docked?: string[];
  /** Built-in page this page shows; such a page is read-only and takes its preset's panels. User pages have none. */
  preset?: string;
  /** Legacy: a built-in page rearranged before built-in pages became read-only; it is read as a user page. */
  edited?: boolean;
  /** The driver's name for a page of their own; unnamed pages read "Page n". */
  name?: string;
  /** Pages 2…n; the top-level fields are always page 1. */
  pages?: ReplayPanelPage[];
  /** 0 is page 1, 1 is `pages[0]`; out of range means page 1. */
  activePage?: number;
  /** Premade pages this layout has already been offered, so a deleted one is not added back. */
  knownPresets?: string[];
}
export type ReplayPanelPage = Omit<ReplayPanelLayout, "pages" | "activePage" | "knownPresets">;
