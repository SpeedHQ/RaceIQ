import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { PAGE_PILL } from "../tune/browser/styles";

/** The shared top row of the experiment pages. */
export function PageHeader({ title, subtitle, back, children }: { title: string; subtitle?: string; back?: { label: string; onClick: () => void }; children?: ReactNode }) {
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2.5">
      {back && (
        <button type="button" onClick={back.onClick} aria-label={back.label} title={back.label} className={`${PAGE_PILL} w-[38px] !px-0`}>
          <ArrowLeft aria-hidden="true" className="size-4" />
        </button>
      )}
      <h1 title={title} className="min-w-0 truncate text-logbook-heading leading-[1.2] font-semibold tracking-logbook-heading text-app-text">{title}</h1>
      {subtitle && <p title={subtitle} className="min-w-0 truncate text-app-subtext text-app-text-muted">{subtitle}</p>}
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2.5 @min-[1000px]/workspace:ml-auto">{children}</div>
    </header>
  );
}

/** Fills the window beside the sidebar on wide screens and scrolls as one column below 1000 px. */
export const PAGE_CLASS = "flex min-w-0 flex-col gap-3.5 px-7 pt-6 pb-3.5 text-app-subtext leading-[1.45] text-app-text tabular-nums @max-[585px]/workspace:px-4 @min-[1000px]/workspace:h-[100cqh] @min-[1000px]/workspace:min-h-[480px]";
