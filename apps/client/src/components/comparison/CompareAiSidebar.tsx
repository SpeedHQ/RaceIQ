import { m } from "@raceiq/client-platform/messages";
import { CompareAiPanel } from "./CompareAiPanel";
import type { CompareAiPanelProps } from "./compare-ai-types";

export function CompareAiSidebar({ width, ...panel }: CompareAiPanelProps & { width: number }) {
  return (
    <section id="compare-ai-panel" aria-label={m.ai_chat_title()} className="absolute top-0 right-0 z-30 flex h-[42rem] max-h-full min-h-0 max-w-full shrink-0 flex-col overflow-hidden rounded-app-card border border-app-border bg-app-card @5xl/workspace:relative @5xl/workspace:inset-auto @5xl/workspace:z-auto @5xl/workspace:h-full @5xl/workspace:border-0" style={{ width }}>
      <CompareAiPanel {...panel} />
    </section>
  );
}
