import type { RefObject } from "react";
import { m } from "@raceiq/client-platform/messages";
import { CompareAiPanel, type CompareAiPanelHandle } from "./CompareAiPanel";

interface CompareAiSidebarProps {
  lapA: { id: number; label: string; lapTime: number };
  lapB: { id: number; label: string; lapTime: number };
  panelRef: RefObject<CompareAiPanelHandle | null>;
  headerTarget: HTMLDivElement | null;
  width: number;
  /** Named track segments (startFrac/endFrac) for AI-segment click resolution. */
  segments?: { name: string; startFrac: number; endFrac: number }[];
  keyTerms?: string[];
  /** Move the track cursor / chart to a normalised lap fraction. */
  onJumpToFrac?: (frac: number) => void;
}

export function CompareAiSidebar({ lapA, lapB, panelRef, headerTarget, width, segments, keyTerms, onJumpToFrac }: CompareAiSidebarProps) {
  return (
    <section id="compare-ai-panel" aria-label={m.label_ai_analysis()} className="absolute top-0 right-0 z-30 flex h-[42rem] max-h-full min-h-0 max-w-full shrink-0 flex-col overflow-y-auto rounded-app-card border border-app-border bg-app-card @5xl/workspace:relative @5xl/workspace:inset-auto @5xl/workspace:z-auto @5xl/workspace:h-full @5xl/workspace:border-0" style={{ width }}>
      <CompareAiPanel ref={panelRef} lapA={lapA} lapB={lapB} panelOpen headerTarget={headerTarget} segments={segments} keyTerms={keyTerms} onJumpToFrac={onJumpToFrac} />
    </section>
  );
}
