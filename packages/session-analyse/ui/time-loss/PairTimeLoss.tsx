import type { ReactNode } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { CornerLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { m } from "@raceiq/client-platform/messages";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { cn } from "@raceiq/frontend-pure/class-names";
import { CornerPicture } from "./CornerPicture";
import { LossCharts } from "./LossCharts";
import { cornerColor, LossMap, LossStatus, signed, UnrecordedNote, useCornerReading } from "./loss-parts";
import { useCornerSelection } from "./use-corner-selection";
import { useLapLoss } from "./use-lap-loss";

const NO_LAPS: readonly number[] = [];
const CARD_CLASS = "rounded-app-card bg-app-card";

function CornerStrip({ corners, selected, shown, onSelect }: { corners: readonly CornerLoss[]; selected: number | null; shown: number | undefined; onSelect: (corner: number) => void }) {
  return (
    <section aria-label={m.time_loss_corners()} className={cn(CARD_CLASS, "grid shrink-0 grid-cols-[repeat(auto-fit,minmax(4rem,1fr))] gap-1 p-1.5")}>
      {corners.map((corner) => (
        <button key={corner.index} type="button" data-testid="corner-loss-row" title={corner.label} aria-pressed={selected === corner.index} aria-current={shown === corner.index || undefined} onClick={() => onSelect(corner.index)}
          className="flex min-h-14 min-w-0 cursor-pointer flex-col items-center justify-center rounded-2xl px-1 hover:bg-app-card-raised focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent aria-[current=true]:bg-app-surface-hover">
          <span className="max-w-full truncate text-app-detail text-app-text-secondary">{corner.label}</span>
          <span className="text-app-heading font-semibold tabular-nums" style={{ color: cornerColor(corner) }}>{signed(corner.lossS)}</span>
        </button>
      ))}
    </section>
  );
}

function LapHeading({ badge, label, className }: { badge: string; label: string; className: string }) {
  return <th scope="col" className={cn("w-20 pb-2 text-right font-semibold", className)}><span aria-hidden="true">{badge}</span><span className="sr-only">{label}</span></th>;
}

function PairCornerCard({ corner, gameId, picture }: { corner: CornerLoss; gameId: GameId; picture: ReactNode }) {
  const { headline, rows } = useCornerReading(corner, gameId);
  return (
    <section data-testid="corner-card" aria-label={corner.label} className={cn(CARD_CLASS, "flex min-w-0 flex-col overflow-hidden text-app-subtext @5xl/workspace:overflow-y-auto")}>
      <div className="px-[22px] py-5">
        <h2 className="text-app-heading font-semibold text-app-text">{corner.label}</h2>
        <div className="mt-3 text-app-instrument-value leading-none" style={{ color: cornerColor(corner) }}><DotNumber value={signed(corner.lossS)} /></div>
        <p className="mt-3 text-app-title font-semibold text-app-text">{headline}</p>
        <table className="mt-4 w-full tabular-nums">
          <thead>
            <tr>
              <td />
              <LapHeading badge="A" label={m.compare_lap_a()} className="text-comparison-lap-a" />
              <LapHeading badge="B" label={m.compare_lap_b()} className="text-comparison-lap-b" />
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, own, ref]) => (
              <tr key={label} className="border-t border-app-border text-app-text">
                <th scope="row" className="py-2 text-left font-normal text-app-text-secondary">{label}</th>
                <td className="text-right">{own}</td>
                <td className="text-right">{ref}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-auto shrink-0">{picture}</div>
    </section>
  );
}

/** Time loss of one chosen lap against another: corners on top, the shown corner beside the map, the traces below. Fills its container on wide workspaces. */
export function PairTimeLoss({ gameId, lap, reference }: { gameId: GameId; lap: LapMeta; reference: LapMeta }) {
  const { trackId } = lap;
  const { set, failed, retry, edges, loss } = useLapLoss({ gameId, trackId, routeId: lap.freeRoamRun?.routeId, lapId: lap.id, refId: reference.id });
  const { corner, setCorner, toggleCorner, cursor, setCursor, shown } = useCornerSelection(loss);

  if (!set || !loss) return <div className={cn(CARD_CLASS, "px-[22px] py-5")}><LossStatus failed={failed} onRetry={retry} /></div>;
  return (
    <div className="relative min-w-0 @5xl/workspace:min-h-0 @5xl/workspace:flex-1 @5xl/workspace:basis-0">
      <div className="flex min-w-0 flex-col gap-[14px] @5xl/workspace:absolute @5xl/workspace:inset-0 @5xl/workspace:overflow-y-auto">
        <UnrecordedNote loss={loss} />
        {loss.corners.length
          ? <CornerStrip corners={loss.corners} selected={corner} shown={shown?.index} onSelect={toggleCorner} />
          : <p data-testid="time-loss-no-corners" className="text-app-subtext text-app-text-muted">{m.time_loss_no_corners()}</p>}
        <div className={cn("grid min-w-0 grid-cols-1 gap-[14px] @5xl/workspace:min-h-60 @5xl/workspace:flex-1 @5xl/workspace:grid-rows-1", shown && "@5xl/workspace:grid-cols-[320px_minmax(0,1fr)]")}>
          {shown && <PairCornerCard corner={shown} gameId={gameId} picture={<CornerPicture gameId={gameId} trackId={trackId} set={set} refId={reference.id} corner={shown} />} />}
          <LossMap gameId={gameId} trackId={trackId} set={set} lapId={lap.id} loss={loss} edges={edges} corner={corner} otherLapIds={NO_LAPS} cursor={cursor} onCursor={setCursor} onCorner={setCorner} className={cn(CARD_CLASS, "@5xl/workspace:aspect-auto @5xl/workspace:h-full @5xl/workspace:min-h-0")} />
        </div>
        <LossCharts set={set} lapId={lap.id} refId={reference.id} loss={loss} corner={corner} cursor={cursor} onCursor={setCursor} onCorner={setCorner} gameId={gameId} className={cn(CARD_CLASS, "shrink-0 px-[22px] py-4")} />
      </div>
    </div>
  );
}
