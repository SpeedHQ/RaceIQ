import type { ReactNode } from "react";
import { cn } from "@raceiq/frontend-pure/class-names";
import { Label } from "./label";

const SEARCH_TARGET = "scroll-mt-4 rounded focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-app-accent";
const HELP = "text-app-detail text-app-text-secondary";

interface SettingRowProps {
  /** Rendered as `setting-<id>`, which settings search scrolls to and focuses. */
  id: string;
  label: string;
  help?: ReactNode;
  children: ReactNode;
  stacked?: boolean;
  /** Id of the control, so that a click on the label reaches it. */
  htmlFor?: string;
}

export function SettingRow({ id, label, help, children, stacked = false, htmlFor }: SettingRowProps) {
  return (
    <div id={`setting-${id}`} tabIndex={-1} className={cn(SEARCH_TARGET, stacked ? "space-y-3" : "flex flex-wrap items-center justify-between gap-x-7 gap-y-2")}>
      <div className={cn("min-w-0 space-y-1", !stacked && "flex-[1_1_16rem]")}>
        <Label htmlFor={htmlFor} className="text-app-subtext leading-snug text-app-text">{label}</Label>
        {help && <div className={cn(HELP, "space-y-1")}>{help}</div>}
      </div>
      {stacked ? children : <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** Rows under a small heading. `id` makes the whole group a search target. */
export function SettingGroup({ id, title, description, children }: { id?: string; title?: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section id={id && `setting-${id}`} tabIndex={id ? -1 : undefined} aria-label={title} className={cn("space-y-5", SEARCH_TARGET)}>
      {(title || description) && (
        <div className="space-y-1">
          {title && <h3 className="text-app-body font-semibold text-app-text">{title}</h3>}
          {description && <div className={HELP}>{description}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
