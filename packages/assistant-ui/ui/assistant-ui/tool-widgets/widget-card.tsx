import { type ReactNode, useId } from "react";

export function WidgetCard({ title, subtitle, children }: { title: string; subtitle?: string | undefined; children: ReactNode }) {
  const titleId = useId();
  return (
    <section
      data-slot="tool-widget"
      aria-labelledby={titleId}
      className="my-2 w-full min-w-0 space-y-2 rounded-lg border border-app-border bg-app-surface px-3 py-2.5 text-app-label text-app-text wrap-break-word"
    >
      <header>
        <h4 id={titleId} className="text-app-detail font-semibold">{title}</h4>
        {subtitle && <p className="text-app-compact text-app-text-muted">{subtitle}</p>}
      </header>
      {children}
    </section>
  );
}
