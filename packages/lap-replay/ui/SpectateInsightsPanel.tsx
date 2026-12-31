import { useState } from "react";
import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import { InsightPanel } from "./InsightPanel";
import { SpectateLapTabs } from "./SpectateLapTabs";
import type { ReplayPartsLoading, SpectateController, ReplaySession } from "@raceiq/lap-replay-contracts";
import { Button } from "@raceiq/client-ui/button";
import { m } from "@raceiq/client-platform/messages";

export function SpectateInsightsPanel({ pair, controller, loading }: { pair: ReplaySession; controller: SpectateController; loading?: ReplayPartsLoading }) {
  const [side, setSide] = useState<"a" | "b">("a");
  const selectedSide = side === "b" && pair.b ? "b" : "a";
  const replay = selectedSide === "a" ? pair.a.replay : pair.b!.replay;
  if (pair.a.parts && !pair.a.parts.source.summary) {
    return loading?.summaryFailed
      ? <div role="alert" className="flex items-center gap-3 p-3 text-app-detail text-status-danger">
        {m.spectate_findings_failed()}
        <Button type="button" variant="app-outline" size="app-sm" onClick={loading.retry}>{m.spectate_retry()}</Button>
      </div>
      : <p className="p-3 text-app-detail text-app-text-muted">{m.spectate_whole_lap_loading()}</p>;
  }
  const content = <div className="p-3">
    <InsightPanel key={selectedSide} insights={(replay.insights ?? []) as LapInsight[]} detectorCoverage={replay.detectorCoverage ?? []}
      onJumpToFrame={(index) => controller.seekFrame(selectedSide, index, false)} />
  </div>;
  return <div data-spectate-insights-side={selectedSide} className="h-full overflow-y-auto">
    {pair.b ? <SpectateLapTabs side={selectedSide} onSideChange={setSide}>{content}</SpectateLapTabs> : content}
  </div>;
}
