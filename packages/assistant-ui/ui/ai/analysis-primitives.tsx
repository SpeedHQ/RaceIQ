import type { ReactNode } from "react";

import type { AnalysisHighlight, HandlingItem, PaceItem, Segment } from "./analysis-types";
import { ASSESSMENT_BG, ASSESSMENT_COLORS } from "./analysis-utils";

function humanizeLabel(raw: string): string {
  return raw
    .replace(/[_-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
}

export function MetricCard({ item }: { item: PaceItem | HandlingItem }) {
  return (
    <div className={`rounded-lg border px-2.5 py-1.5 ${ASSESSMENT_BG[item.assessment]}`}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-app-caption text-app-text-secondary uppercase tracking-wide">{humanizeLabel(item.label)}</span>
        <span className={`text-app-compact font-mono font-semibold ${ASSESSMENT_COLORS[item.assessment]}`}>{item.value}</span>
      </div>
      <p className="text-app-caption text-app-text-secondary mt-0.5 leading-relaxed">{item.detail}</p>
    </div>
  );
}

export function TrackCard({
  seg,
  color,
  onJumpToFrac,
  onFocusCorner,
  onHighlightsChange,
  className,
  children,
}: {
  seg: Segment | null;
  color: "good" | "warning" | "critical";
  onJumpToFrac?: (frac: number) => void;
  onFocusCorner?: () => boolean;
  onHighlightsChange?: (h: AnalysisHighlight[]) => void;
  className?: string;
  children: ReactNode;
}) {
  const clickable = !!(seg && (onFocusCorner || onJumpToFrac));
  const activate = () => {
    if (!seg) return;
    if (onFocusCorner) {
      onFocusCorner();
      onHighlightsChange?.([{ startFrac: seg.startFrac, endFrac: seg.endFrac, color, label: seg.name }]);
      return;
    }
    onJumpToFrac?.((seg.startFrac + seg.endFrac) / 2);
    onHighlightsChange?.([{ startFrac: seg.startFrac, endFrac: seg.endFrac, color, label: seg.name }]);
  };
  return (
    <div
      className={`${className ?? ""} ${clickable ? "cursor-pointer hover:brightness-110 transition" : ""}`}
      data-corner-card={clickable ? seg?.name : undefined}
      {...(clickable
        ? {
            role: "button" as const,
            tabIndex: 0,
            onClick: activate,
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                activate();
              }
            },
          }
        : {})}
    >
      {children}
    </div>
  );
}

export function SectionHeader({ icon, title }: { icon: ReactNode; title: string }) {
  return (
    <div className="flex items-center gap-1.5 mb-2">
      <span className="text-app-text-secondary">{icon}</span>
      <h3 className="text-app-caption font-semibold text-app-text uppercase tracking-wider">{title}</h3>
    </div>
  );
}
