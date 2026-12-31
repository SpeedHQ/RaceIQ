import type { ReactNode } from "react";
import { cn } from "@raceiq/frontend-pure/class-names";

/** Titled card for the panels under the first screen. */
export function LiveCard({ title, action, className, children }: { title: string; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={cn("min-w-0 rounded-app-card bg-app-card px-[22px] pt-5 pb-6", className)}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-app-heading font-semibold text-app-text">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}
