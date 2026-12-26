import { type ReactNode, useMemo, useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import { cornerIndexAt, type CornerLoss, type LapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { CornerPicture } from "./CornerPicture";
import { LossCharts } from "./LossCharts";
import { CornerCard, CornerList, LossMap, LossStatus } from "./loss-parts";
import { useLapLoss } from "./use-lap-loss";

const NO_LAPS: readonly number[] = [];

/** Where one lap loses time against another: corner list, map, corner card and charts. Fits its container when there is room beside the map. */
export function LossDetail({ gameId, trackId, routeId, lapId, refId, lineLapIds = NO_LAPS, header }: {
  gameId: GameId;
  trackId: string | undefined;
  routeId?: string;
  lapId: number;
  refId: number;
  /** Laps whose lines show when a corner is selected. */
  lineLapIds?: readonly number[];
  header: (loss: LapLoss | null) => ReactNode;
}) {
  const [corner, setCorner] = useState<number | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const { set, failed, retry, edges, loss } = useLapLoss({ gameId, trackId, routeId, lapId, refId });

  const otherLapIds = useMemo(() => lineLapIds.filter((id) => id !== lapId && id !== refId), [lineLapIds, lapId, refId]);

  const cursorCorner = cursor == null || !loss ? null : cornerIndexAt(loss, cursor);
  const worst = loss?.corners.reduce<CornerLoss | undefined>((max, candidate) => (!max || candidate.lossS > max.lossS ? candidate : max), undefined);
  const shown = loss?.corners[corner ?? cursorCorner ?? -1] ?? worst;

  return (
    <div className="grid min-w-0 grid-cols-1 gap-4 p-4 @4xl/workspace:h-full @4xl/workspace:min-h-[38rem] @4xl/workspace:grid-cols-[18rem_minmax(0,1fr)] @4xl/workspace:grid-rows-1">
      <div className="flex min-w-0 flex-col gap-4 font-mono tabular-nums @4xl/workspace:min-h-0 @4xl/workspace:overflow-y-auto">
        {header(loss)}
        {loss && <CornerList loss={loss} selected={corner} current={cursorCorner} onSelect={(index) => setCorner(corner === index ? null : index)} />}
      </div>
      <div className="flex min-w-0 flex-col gap-4 @4xl/workspace:min-h-0">
        {!loss && <LossStatus failed={failed} onRetry={retry} />}
        {set && loss && (
          <>
            <LossMap gameId={gameId} trackId={trackId} set={set} lapId={lapId} loss={loss} edges={edges} corner={corner} pointTo={shown?.index} otherLapIds={otherLapIds} cursor={cursor} onCursor={setCursor} onCorner={setCorner} className="@4xl/workspace:aspect-auto @4xl/workspace:min-h-0 @4xl/workspace:flex-1" />
            <div className="grid shrink-0 grid-cols-1 gap-4 @3xl/workspace:grid-cols-[17rem_minmax(0,1fr)]">
              {shown && <CornerCard corner={shown} gameId={gameId} picture={<CornerPicture gameId={gameId} trackId={trackId} set={set} refId={refId} corner={shown} />} />}
              <LossCharts set={set} lapId={lapId} refId={refId} loss={loss} corner={corner} cursor={cursor} onCursor={setCursor} gameId={gameId} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
