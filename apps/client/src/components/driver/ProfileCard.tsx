import type { ReactNode } from "react";

export function ProfileCard({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl border border-app-border bg-app-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-app-text">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}
