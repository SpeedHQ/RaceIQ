import type { ReactNode } from "react";

export function DetailsPanel({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-[14px] bg-app-card-raised p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-app-subtext font-semibold text-app-text">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}
