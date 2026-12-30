import { cornerKey } from "@raceiq/shared/racing/tracks/keys";
import { segmentDisplayNames } from "@raceiq/shared/racing/tracks/segment-label";
import { useMemo, useState } from "react";
import type { ReplaySession, SpectateController, SpectateSegment } from "@raceiq/lap-replay-contracts";
import { m } from "@raceiq/client-platform/messages";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { CornerTargetsPanel } from "./CornerTargetsPanel";
import { GripEnvelopePanel } from "./GripEnvelopePanel";

type RacingLineTab = "corners" | "grip";

function segmentLabels(segments: readonly SpectateSegment[]): Map<string, string> {
  const names = segmentDisplayNames(segments.map((segment) => ({ ...segment })));
  const labels = new Map<string, string>();
  segments.forEach((segment, index) => {
    const name = names[index];
    if (segment.type === "corner" && segment.number !== undefined && name) labels.set(cornerKey([segment.number, ...(segment.covers ?? [])]), name);
  });
  return labels;
}

export function RacingLinePanel({ pair, controller, segments }: { pair: ReplaySession; controller: SpectateController; segments: readonly SpectateSegment[] }) {
  const [tab, setTab] = useState<RacingLineTab>("corners");
  const labels = useMemo(() => segmentLabels(segments), [segments]);
  const lap = pair.comparison.lapA && !("kind" in pair.comparison.lapA) ? pair.comparison.lapA : null;
  const trackId = lap?.trackId;
  const carId = lap?.carId;
  return (
    <div data-testid="racing-line-panel" className="h-full overflow-y-auto p-2">
      <Tabs value={tab} onValueChange={(value) => { if (value === "corners" || value === "grip") setTab(value); }}>
        <TabsList variant="round" className="mb-2 ml-1">
          <TabsTrigger variant="round" value="corners">{m.racing_line_tab_corners()}</TabsTrigger>
          <TabsTrigger variant="round" value="grip">{m.racing_line_tab_grip()}</TabsTrigger>
        </TabsList>
        <TabsContent value="corners">
          <CornerTargetsPanel gameId={pair.gameId} lapId={lap?.id} trackId={trackId} carId={carId}
            segmentLabel={(key) => labels.get(key) ?? null} onSeekDistance={(distance) => controller.seekDistance(distance)} />
        </TabsContent>
        <TabsContent value="grip">
          <GripEnvelopePanel gameId={pair.gameId} trackId={trackId} carId={carId} controller={controller} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
