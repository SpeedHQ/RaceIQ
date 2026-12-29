import type { ReplayPanelLayout } from "@raceiq/shared/platform/runtime/display-settings";
import { usePanelLayout } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { X } from "lucide-react";
import { type ComponentType, type CSSProperties, type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";

export interface SessionAiChatProps {
  lapId: number;
  trackId: string | undefined;
  trackName: string;
  carName: string;
  /** Where the chat puts its own menu. */
  headerTarget: HTMLDivElement | null;
}

export const SESSION_CHAT_ID = "session-ai-chat";

/** The chat keeps the width it has in the single lap view, which stores it under these names. */
const LAYOUT_KEY = "replay-panel-width";
const PANEL_ID = "replay-ai-panel";
const EMPTY_LAYOUT: ReplayPanelLayout = { widths: {}, railWidth: null, preset: "classic" };
const DEFAULT_WIDTH = 380;
const MIN_WIDTH = 270;
/** The page beside the chat keeps at least this. */
const MIN_PAGE_WIDTH = 640;
const RESIZE_STEP = 16;

function useChatWidth() {
  const { layout, loaded, save } = usePanelLayout(LAYOUT_KEY);
  const [dragged, setDragged] = useState<number | null>(null);
  return {
    width: dragged ?? layout?.widths[PANEL_ID] ?? DEFAULT_WIDTH,
    preview: setDragged,
    commit: (width: number) => {
      const saved = layout ?? EMPTY_LAYOUT;
      if (loaded) save({ ...saved, widths: { ...saved.widths, [PANEL_ID]: width } });
      setDragged(null);
    },
  };
}

function ResizeHandle({ width, preview, commit }: ReturnType<typeof useChatWidth>) {
  const drag = useRef<{ pointer: number; startX: number; startWidth: number; width: number } | null>(null);
  const clamp = (handle: HTMLElement, value: number) => {
    const page = handle.closest<HTMLElement>("[data-session-review]")!.clientWidth;
    return Math.round(Math.max(MIN_WIDTH, Math.min(Math.max(MIN_WIDTH, page - MIN_PAGE_WIDTH), value)));
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (current?.pointer !== event.pointerId) return;
    current.width = clamp(event.currentTarget, current.startWidth - (event.clientX - current.startX));
    preview(current.width);
  };
  const release = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (current?.pointer !== event.pointerId) return;
    drag.current = null;
    if (current.width === current.startWidth) preview(null);
    else commit(current.width);
  };
  const resizeByKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowLeft" ? RESIZE_STEP : event.key === "ArrowRight" ? -RESIZE_STEP : 0;
    if (step === 0) return;
    event.preventDefault();
    commit(clamp(event.currentTarget, width + step));
  };
  return (
    <div role="separator" tabIndex={0} aria-orientation="vertical" aria-valuemin={MIN_WIDTH} aria-valuenow={width} aria-label={m.spectate_resize_column({ panel: m.ai_chat_title() })}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        const startWidth = clamp(event.currentTarget, width);
        drag.current = { pointer: event.pointerId, startX: event.clientX, startWidth, width: startWidth };
      }}
      onPointerMove={move} onPointerUp={release} onPointerCancel={release} onKeyDown={resizeByKey}
      className="absolute inset-y-0 left-0 z-10 hidden w-2 cursor-col-resize touch-none rounded-full hover:bg-app-selected focus-visible:bg-app-accent focus-visible:outline-none @6xl/workspace:block" />
  );
}

/** The chat about the focus lap: beside the page when it is wide, over it when it is narrow. */
export function SessionChat({ AiChat, onClose, ...lap }: Omit<SessionAiChatProps, "headerTarget"> & { AiChat: ComponentType<SessionAiChatProps>; onClose: () => void }) {
  const panelRef = useRef<HTMLElement>(null);
  const [headerTarget, setHeaderTarget] = useState<HTMLDivElement | null>(null);
  const chatWidth = useChatWidth();
  useEffect(() => { panelRef.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return;
      onClose();
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);
  return (
    <div className="sticky top-0 z-40 h-[100cqh] w-0 shrink-0 @6xl/workspace:w-(--chat-width)" style={{ "--chat-width": `min(${chatWidth.width}px, 100cqw - ${MIN_PAGE_WIDTH}px)` } as CSSProperties}>
      <aside ref={panelRef} id={SESSION_CHAT_ID} tabIndex={-1} aria-label={m.ai_chat_title()}
        className="absolute inset-y-0 right-0 flex w-[min(380px,100cqw)] flex-col bg-app-bg pt-2.5 pb-2 outline-none @6xl/workspace:w-full @6xl/workspace:pr-5 @6xl/workspace:pb-5">
        <ResizeHandle {...chatWidth} />
        <div className="mb-3.5 flex h-[38px] shrink-0 items-center justify-end gap-1 px-2">
          <div ref={setHeaderTarget} />
          <Button variant="app-ghost" size="icon-lg" className="!rounded-full bg-app-card text-app-text hover:bg-app-card-raised pointer-coarse:size-11" aria-label={m.ai_chat_close()} title={m.ai_chat_close()} onClick={onClose}>
            <X aria-hidden="true" />
          </Button>
        </div>
        <AiChat {...lap} headerTarget={headerTarget} />
      </aside>
    </div>
  );
}
