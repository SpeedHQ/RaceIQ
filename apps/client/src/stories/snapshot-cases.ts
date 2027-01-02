interface StorybookSnapshotCase {
  name: string;
  id: string;
  outputName: string;
  fullPage?: boolean;
  screenshotTarget?: string;
  readyText?: string;
  hoverLabel?: string;
  clickLabel?: string;
  clickRole?: "button" | "combobox";
  readyRole?: "dialog" | "listbox" | "menu";
  readyName?: string;
  waitForVisualReady?: boolean;
  viewport?: { width: number; height: number };
}

// Single screenshot inventory for CI and `bun run ui:diff`.
// Every case names a dedicated export. Shared layouts use comprehensive All Data
// or All States stories; separate cases exist only for layout or interaction
// contracts. Simulator capability differences belong in behavioral tests.
// Never select a default or first export implicitly.
export const DASHBOARD_SNAPSHOT_CASES: readonly StorybookSnapshotCase[] = [
  // Distinct baselines: each simulator owns a different live-dashboard layout.
  {
    name: "F1LiveDashboard",
    id: "dashboards-f1livedashboard--visual-contract",
    outputName: "snapshot-F1LiveDashboard.png",
  },
  {
    name: "ForzaLiveDashboard",
    id: "dashboards-forzalivedashboard--visual-contract",
    outputName: "snapshot-ForzaLiveDashboard.png",
  },
  {
    name: "AccLiveDashboard",
    id: "dashboards-acclivedashboard--selected-strategy",
    outputName: "snapshot-AccLiveDashboard.png",
  },
  {
    name: "AcEvoLiveDashboard",
    id: "dashboards-acevolivedashboard--visual-contract",
    outputName: "snapshot-AcEvoLiveDashboard.png",
  },
  {
    name: "IRacingLiveDashboard",
    id: "dashboards-iracinglivedashboard--visual-contract",
    outputName: "snapshot-IRacingLiveDashboard.png",
  },
  // Distinct interaction contract: read-only setup browsing removes owner actions.
  {
    name: "SetupBrowser",
    id: "setups-setupbrowser--all-data",
    outputName: "snapshot-SetupBrowser.png",
  },
  {
    name: "SetupBrowserReadOnly",
    id: "setups-setupbrowser--all-data-read-only",
    outputName: "snapshot-SetupBrowserReadOnly.png",
  },
  // Distinct layout: designs grouped into one card per car.
  {
    name: "PaintShopGallery",
    id: "screens-paintshop--gallery-all-data",
    outputName: "snapshot-PaintShopGallery.png",
    readyText: "Night race",
  },
  // Shared Combo layouts use simulator-independent fixtures with every supported field.
  {
    name: "ComboDash1",
    id: "dashes-combo-combo-dash-1--all-data",
    outputName: "snapshot-ComboDash1.png",
    viewport: { width: 874, height: 402 },
  },
  {
    name: "ComboDash2",
    id: "dashes-combo-combo-dash-2--all-data",
    outputName: "snapshot-ComboDash2.png",
    viewport: { width: 874, height: 402 },
  },
];

// Dedicated All States story covers semantic text and interaction states together.
export const THEME_SNAPSHOT_CASE: StorybookSnapshotCase = {
  name: "theme semantic states",
  id: "design-system-theme-contract--states",
  outputName: "snapshot-theme-semantic-states.png",
  readyText: "Theme contract",
  hoverLabel: "Hover state",
};

export const REUSABLE_UI_SNAPSHOT_CASES: readonly StorybookSnapshotCase[] = [
  // Primitive stories enumerate visual variants or hold one deterministic open state.
  {
    name: "ReusableButtons",
    id: "ui-reusable-primitives--button-variants",
    outputName: "snapshot-ReusableButtons.png",
    viewport: { width: 900, height: 650 },
  },
  {
    name: "ReusableBadges",
    id: "ui-reusable-primitives--badge-variants",
    outputName: "snapshot-ReusableBadges.png",
    viewport: { width: 900, height: 650 },
  },
  {
    name: "ReusableAvatars",
    id: "ui-reusable-primitives--avatar-variants",
    outputName: "snapshot-ReusableAvatars.png",
    viewport: { width: 900, height: 650 },
  },
  {
    name: "ReusableCollapsible",
    id: "ui-reusable-primitives--collapsible-states",
    outputName: "snapshot-ReusableCollapsible.png",
    viewport: { width: 900, height: 650 },
  },
  {
    name: "ReusableNoteModal",
    id: "ui-reusable-primitives--note-modal-open",
    outputName: "snapshot-ReusableNoteModal.png",
    viewport: { width: 900, height: 700 },
    clickLabel: "Open note",
    readyRole: "dialog",
  },
  {
    name: "ReusablePanelSectionHeader",
    id: "ui-reusable-primitives--panel-section-header-states",
    outputName: "snapshot-ReusablePanelSectionHeader.png",
    viewport: { width: 900, height: 650 },
  },
  {
    name: "ReusableTabs",
    id: "ui-reusable-primitives--tabs-uncontrolled",
    outputName: "snapshot-ReusableTabs.png",
    viewport: { width: 900, height: 650 },
  },
  {
    name: "ReusableDialog",
    id: "ui-reusable-primitives--dialog-sizes",
    outputName: "snapshot-ReusableDialog.png",
    viewport: { width: 900, height: 700 },
    clickLabel: "Open lap summary",
    readyRole: "dialog",
  },
  {
    name: "ReusableCard",
    id: "ui-reusable-primitives--card-shell",
    outputName: "snapshot-ReusableCard.png",
    viewport: { width: 900, height: 650 },
  },
  {
    name: "ReusableTable",
    id: "ui-reusable-primitives--table-shell",
    outputName: "snapshot-ReusableTable.png",
    viewport: { width: 900, height: 650 },
  },
  {
    name: "ReusableSearchSelect",
    id: "ui-reusable-primitives--search-select-menu",
    outputName: "snapshot-ReusableSearchSelect.png",
    viewport: { width: 900, height: 650 },
    readyRole: "listbox",
    readyName: "Search tracks...",
  },
  {
    name: "ReusableSearchMultiSelect",
    id: "ui-reusable-primitives--search-multi-select-menu",
    outputName: "snapshot-ReusableSearchMultiSelect.png",
    viewport: { width: 900, height: 650 },
    readyRole: "listbox",
    readyName: "Search classes...",
  },
  {
    name: "ReusableDropdownMenu",
    id: "ui-reusable-primitives--dropdown-menu-open",
    outputName: "snapshot-ReusableDropdownMenu.png",
    viewport: { width: 900, height: 650 },
    readyRole: "menu",
  },
  // Analysis panels use complete fixed frames; open menu is a distinct interaction state.
  {
    name: "AnalyseDataPanelParity",
    id: "screens-analysedatapanelparity--loaded-main-parity",
    outputName: "snapshot-AnalyseDataPanelParity.png",
    viewport: { width: 1080, height: 800 },
    screenshotTarget: "body",
  },
  {
    name: "AnalyseVizPanel3D",
    id: "screens-analysevizpanel--three-d",
    outputName: "snapshot-AnalyseVizPanel3D.png",
    viewport: { width: 1080, height: 800 },
  },
  {
    name: "AnalyseVizPanel3DViewMenuOpen",
    id: "screens-analysevizpanel--three-d-view-menu-open",
    outputName: "snapshot-AnalyseVizPanel3DViewMenuOpen.png",
    viewport: { width: 1080, height: 800 },
  },
  {
    name: "AnalyseTrackPanel",
    id: "screens-analysevizpanel--track-display",
    outputName: "snapshot-AnalyseTrackPanel.png",
    viewport: { width: 1080, height: 800 },
  },
  // Streaming overlays: every widget live, timing widgets' unavailable/disconnected states,
  // desktop edit outlines, and the Streaming tab with layout editor and host controls.
  {
    name: "StreamingOverlaysAllWidgetsLive",
    id: "streaming-overlays--all-widgets-live",
    outputName: "snapshot-StreamingOverlaysAllWidgetsLive.png",
    // Body overflow is hidden, so the gallery needs a viewport tall enough to paint every widget.
    viewport: { width: 1920, height: 3100 },
  },
  {
    name: "StreamingOverlaysTimingUnsupported",
    id: "streaming-overlays--timing-widgets-unsupported",
    outputName: "snapshot-StreamingOverlaysTimingUnsupported.png",
    viewport: { width: 1400, height: 500 },
  },
  {
    name: "StreamingOverlaysDisconnected",
    id: "streaming-overlays--widgets-disconnected",
    outputName: "snapshot-StreamingOverlaysDisconnected.png",
    viewport: { width: 1400, height: 800 },
  },
  {
    name: "StreamingOverlaysDesktopCanvasEditing",
    id: "streaming-overlays--desktop-canvas-editing",
    outputName: "snapshot-StreamingOverlaysDesktopCanvasEditing.png",
    viewport: { width: 1280, height: 720 },
  },
  {
    name: "StreamingTab",
    id: "streaming-overlays--streaming-tab",
    outputName: "snapshot-StreamingTab.png",
    // Header, desktop host controls and layout editor; per-widget previews are covered by the gallery above.
    viewport: { width: 1920, height: 1400 },
  },
];
const CORE_STORYBOOK_SNAPSHOT_CASES: readonly StorybookSnapshotCase[] = [...DASHBOARD_SNAPSHOT_CASES, THEME_SNAPSHOT_CASE];
export const STORYBOOK_SNAPSHOT_CASES: readonly StorybookSnapshotCase[] = [...CORE_STORYBOOK_SNAPSHOT_CASES, ...REUSABLE_UI_SNAPSHOT_CASES];
