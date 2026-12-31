import type { ReactNode } from "react";
import { cn } from "@raceiq/frontend-pure/class-names";
import { CARD_CLASS } from "../debrief/shared";

/** A card of the review overview. Beside each other the cards share the height of the page, so they are tighter on low windows. */
export function ReviewCard({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <section aria-label={label} className={cn(CARD_CLASS, "flex flex-col px-4.5 py-4", className)}>{children}</section>;
}

export function CardTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex min-h-7 shrink-0 items-center justify-between gap-3">
      <h2 className="min-w-0 truncate text-app-heading font-medium text-app-text">{children}</h2>
      {aside}
    </div>
  );
}
