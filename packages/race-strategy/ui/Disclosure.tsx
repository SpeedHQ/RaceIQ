import type { ReactNode } from "react";

export const checkboxClass = "size-4 shrink-0 accent-app-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent disabled:cursor-not-allowed disabled:opacity-50";

/** Native details keeps keyboard and find-in-page behaviour; the marker is replaced with the app chevron. */
export function Disclosure({ summary, className, summaryClassName, open, children }: { summary: ReactNode; className?: string; summaryClassName?: string; open?: boolean; children: ReactNode }) {
  return <details open={open} className={`min-w-0 ${className ?? ""}`}>
    <summary className={`flex cursor-pointer list-none items-center gap-1.5 rounded text-app-text transition-colors hover:text-app-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent [&::-webkit-details-marker]:hidden ${summaryClassName ?? ""}`}>
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0 text-app-text-muted transition-transform [details[open]>summary>&]:rotate-90" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="m6 4 4 4-4 4" /></svg>
      {summary}
    </summary>
    {children}
  </details>;
}
