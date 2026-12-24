import type { ComponentProps } from "react";
import { cn } from "@raceiq/frontend-pure/class-names";

const chevron = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%239ca3af' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m4 6 4 4 4-4'/%3E%3C/svg%3E\")";

/** Native keyboard and mobile selection with the shared cockpit field styling. */
export function NativeSelect({ className, style, ...props }: ComponentProps<"select">) {
  return <select className={cn(
    "w-full min-w-0 appearance-none rounded border border-app-border-input bg-app-surface-alt bg-[length:1rem] bg-[position:right_0.5rem_center] bg-no-repeat py-1.5 pl-2 pr-8 text-app-detail text-app-text outline-none transition-colors focus:border-app-accent disabled:cursor-not-allowed disabled:opacity-50 [&>option]:bg-app-surface-alt [&>option]:text-app-text",
    className,
  )} style={{ backgroundImage: chevron, ...style }} {...props} />;
}
