const SCENE = "@container/scene relative flex min-h-0 flex-1 flex-col overflow-hidden max-sm:has-[[data-spectate-overview]]:min-h-[calc(var(--spectate-inputs-height,8rem)+28rem)]";
const PAGES = "flex min-w-0 gap-0.5 overflow-x-auto whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";
const ROW_SEPARATOR = "absolute inset-x-0 z-40 h-3 cursor-row-resize touch-none outline-none after:pointer-events-none after:absolute after:inset-x-0 after:top-1/2 after:h-0.5 after:-translate-y-1/2 after:bg-app-accent after:opacity-0 focus-visible:after:opacity-100";
const END_SEPARATOR = "absolute inset-y-0 right-0 w-2 cursor-col-resize touch-none outline-none after:pointer-events-none after:absolute after:inset-y-0 after:right-0 after:w-0.5 after:bg-app-accent after:opacity-0 focus-visible:after:opacity-100";
/** Panels paint the page background; inside a card that is the card's gray. */
const CARD = "rounded-app-card bg-app-card [--app-bg:var(--app-card)]";

/** Class names of the workspace: panels float as cards beside a scene on the page. */
export const workspaceLook = {
  scene: `${SCENE} [&_[role=toolbar]]:rounded-2xl [&_[role=toolbar]]:border-0 [&_[role=toolbar]]:bg-app-card [&_[role=toolbar]]:gap-0.5 [&_[role=toolbar]]:p-1 [&_[role=toolbar]_button]:rounded-xl [&_[role=toolbar]_button]:border-0 [&_[role=toolbar]_[data-active]]:bg-app-selected [&_[role=toolbar]_[role=group]]:rounded-xl [&_[role=toolbar]_[role=group]]:border-0 [&_[role=toolbar]_[role=group]]:bg-app-card [&_[data-spectate-inputs]]:rounded-2xl [&_[data-spectate-inputs]]:border-0 [&_[data-spectate-inputs]]:bg-app-card/85`,
  headerRow: "flex shrink-0 justify-end pb-3.5",
  header: "flex min-w-0 max-w-full items-center justify-end gap-1.5",
  pages: `${PAGES} h-9.5 rounded-full bg-app-card p-1`,
  pageTab: "rounded-full px-3.5",
  pageTabActive: "bg-app-selected font-medium text-app-text",
  pinnedToggle: "ml-1 flex h-9.5 shrink-0 items-center justify-center gap-1.5 !rounded-full !border-transparent px-3.75 text-app-detail font-medium",
  pinnedToggleOpen: "bg-app-selected text-app-text hover:bg-app-selected hover:text-app-text",
  pinnedToggleClosed: "bg-app-card text-app-text hover:bg-app-card-raised hover:text-app-text",
  phoneDock: "flex min-h-svh shrink-0 flex-col gap-3.5 pt-3.5",
  phonePanel: "flex flex-col",
  phoneSection: `relative flex flex-col overflow-hidden pb-3 ${CARD}`,
  phoneBrief: `shrink-0 px-5 py-3.5 ${CARD}`,
  phoneKey: `sticky top-0 z-20 overflow-hidden ${CARD}`,
  phoneEmpty: `flex flex-col gap-2 p-5 ${CARD}`,
  brief: `mb-3.5 ml-3.5 shrink-0 px-5 py-3.5 ${CARD}`,
  key: `mb-3.5 ml-3.5 shrink-0 overflow-hidden ${CARD}`,
  empty: `ml-3.5 flex shrink-0 flex-col gap-2 self-start p-5 ${CARD}`,
  rail: "flex min-h-0 min-w-0 flex-1 overflow-y-hidden overflow-x-auto bg-app-bg",
  column: "relative flex h-full shrink-0 flex-col gap-3.5 overflow-y-auto pl-3.5",
  nextColumn: "",
  section: `relative flex min-h-0 flex-1 flex-col overflow-hidden pb-3 ${CARD}`,
  stackSeparator: `${ROW_SEPARATOR} -top-3.25`,
  endSeparator: END_SEPARATOR,
  pinnedColumn: "relative z-30 flex h-full min-h-0 shrink-0 flex-col bg-app-bg pl-3.5",
  titleBar: "flex h-11 min-w-0 shrink-0 items-center gap-2 pr-3.5 pl-5 text-app-label",
  titleBarDraggable: "bg-app-card-raised",
  titleBarIdle: "",
  titleBarInline: "",
  titleText: "text-app-subtext font-semibold text-app-text",
  /** Height a section adds around its content, in pixels: the title bar and any space below the content. */
  sectionChrome: 56,
};
