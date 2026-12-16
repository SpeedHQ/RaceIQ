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
}
