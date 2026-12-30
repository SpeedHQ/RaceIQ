import type { ReactNode } from "react";

const TONES = {
  measured: "bg-app-card",
  written: "border border-app-border-input",
};

/** Filled cards hold measurements. Text written by AI sits in an outlined card, so it never looks measured. */
export function ProfileCard({ title, aside, tone = "measured", className = "", children }: { title?: string; aside?: ReactNode; tone?: keyof typeof TONES; className?: string; children: ReactNode }) {
  return (
    <section className={`flex min-w-0 flex-col rounded-app-card px-[18px] py-[18px] @min-[768px]/workspace:px-[22px] @min-[768px]/workspace:pt-5 @min-[768px]/workspace:pb-6 ${TONES[tone]} ${className}`}>
      {title !== undefined && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-app-heading font-semibold text-app-text">{title}</h2>
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}
