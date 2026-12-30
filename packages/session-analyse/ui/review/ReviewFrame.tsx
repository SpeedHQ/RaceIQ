import { type ReactNode, useCallback } from "react";

/** Header over the full width, with the page and the chat side by side below it, so opening the chat never moves the header. */
export function ReviewFrame({ header, chat, children }: { header: ReactNode; chat: ReactNode; children: ReactNode }) {
  const headerRef = useCallback((node: HTMLDivElement | null) => {
    const frame = node?.parentElement;
    if (!node || !frame) return;
    const observer = new ResizeObserver(() => frame.style.setProperty("--review-header", `${node.offsetHeight}px`));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div data-session-review="" data-chat-open={chat ? "" : undefined} className="group/review flex min-h-full flex-col">
      <div ref={headerRef} className="sticky top-0 z-30">{header}</div>
      <div className="flex min-w-0 flex-1">
        <div className="@container/workspace flex min-w-0 flex-1 flex-col">{children}</div>
        {chat}
      </div>
    </div>
  );
}
