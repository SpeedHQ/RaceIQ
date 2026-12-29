import type { ReactNode } from "react";

/** Takes the height left in a flex column on wide pages and scrolls only when that is too little; flows with the page on narrow ones. */
export function FillRest({ children }: { children: ReactNode }) {
  return (
    <div className="relative @4xl/workspace:min-h-0 @4xl/workspace:flex-1 @4xl/workspace:basis-0">
      <div className="@4xl/workspace:absolute @4xl/workspace:inset-0 @4xl/workspace:overflow-y-auto">{children}</div>
    </div>
  );
}
