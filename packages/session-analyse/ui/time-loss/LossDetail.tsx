import { type ReactNode, useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import { cornerIndexAt, type CornerLoss, type LapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { CornerPicture } from "./CornerPicture";
import { LossCharts } from "./LossCharts";
import { CornerCard, CornerList, LossMap, LossStatus } from "./loss-parts";
import { useLapLoss } from "./use-lap-loss";

/** Where one lap loses time against another: corner list, map, corner card and charts. */
export function LossDetail({ gameId, trackId, routeId, lapId, refId, header }: {
  gameId: GameId;
  trackId: string | undefined;
  routeId?: string;
  lapId: number;
  refId: number;
  header: (loss: LapLoss | null) => ReactNode;
}) {
  const [corner, setCorner] = useState<number | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const { set, failed, retry, edges, loss } = useLapLoss({ gameId, trackId, routeId, lapId, refId });

  const cursorCorner = cursor == null || !loss ? null : cornerIndexAt(loss, cursor);
  const worst = loss?.corners.reduce<CornerLoss | undefined>((max, candidate) => (!max || candidate.lossS > max.lossS ? candidate : max), undefined);
  const shown = loss?.corners[corner ?? cursorCorner ?? -1] ?? worst;

  return (
    <div className="grid min-w-0 grid-cols-1 gap-4 p-4 @4xl/workspace:grid-cols-[18rem_minmax(0,1fr)]">
      <div className="min-w-0 space-y-4 font-mono tabular-nums">
        {header(loss)}
        {loss && <CornerList loss={loss} selected={corner} current={cursorCorner} onSelect={(index) => setCorner(corner === index ? null : index)} />}
      </div>
      <div className="min-w-0 space-y-4">
        {!loss && <LossStatus failed={failed} onRetry={retry} />}
        {set && loss && (
          <>
            <LossMap gameId={gameId} trackId={trackId} set={set} lapId={lapId} loss={loss} edges={edges} corner={corner} pointTo={shown?.index} cursor={cursor} onCursor={setCursor} onCorner={setCorner} />
            <div className="grid grid-cols-1 gap-4 @3xl/workspace:grid-cols-[17rem_minmax(0,1fr)]">
              {shown && <CornerCard corner={shown} gameId={gameId} picture={<CornerPicture gameId={gameId} trackId={trackId} set={set} refId={refId} corner={shown} />} />}
              <LossCharts set={set} lapId={lapId} refId={refId} loss={loss} corner={corner} cursor={cursor} onCursor={setCursor} gameId={gameId} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
