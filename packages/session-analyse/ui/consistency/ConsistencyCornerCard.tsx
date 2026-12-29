import type { CornerLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import type { GameId } from "@raceiq/shared/games/ids";
import { Link } from "@tanstack/react-router";
import { CARD_CLASS } from "../debrief/shared";
import type { Against, LapGap, SessionGaps } from "./gap-model";
import { cornerVerdict, gapColor, gapText } from "./gap-text";

/** Where Coaching opens. */
export interface CoachingTarget { to: string; search: (previous: Record<string, unknown>) => Record<string, unknown> }

const LINK_FROM_S = 0.05;

export function ConsistencyCornerCard({ gameId, against, corner, laps, gaps, coaching }: {
  gameId: GameId;
  against: Against;
  /** The corner of the chosen lap or of the average. */
  corner: CornerLoss;
  laps: readonly LapGap[];
  gaps: SessionGaps;
  coaching: CoachingTarget | null;
}) {
  const { speed, speedLabel } = useUnits(gameId);
  const setBy = gaps.setBy[corner.index]!;
  const others = laps.length > 1 ? laps.filter(({ trace }) => trace.lapId !== setBy.lapId) : laps;
  const rows = laps.map(({ trace, loss }) => ({ id: trace.lapId, name: m.analyse_lap_number({ lap: trace.lapNumber }), gapS: loss.corners[corner.index]!.lossS, ...loss.corners[corner.index]!.lap }));
  const reference = { id: 0, name: (against === "best" ? m.consistency_best_lap_number : m.consistency_theoretical_lap_number)({ lap: setBy.lapNumber }), gapS: null, ...corner.ref };
  return (
    <section data-testid="consistency-corner-card" aria-label={corner.label} className={`${CARD_CLASS} flex min-h-0 flex-col items-start px-[22px] py-5 text-app-subtext @5xl/workspace:py-4`}>
      <h2 className="text-app-title font-semibold text-app-text">{corner.label}</h2>
      <div className="mt-3 @5xl/workspace:mt-2 text-app-instrument-value leading-none" style={{ color: gapColor(corner.lossS) }}><DotNumber value={gapText(corner.lossS)} /></div>
      <p className="mt-3 @5xl/workspace:mt-2 text-app-body font-medium text-app-text">{cornerVerdict(against, corner.label, others.map(({ loss }) => loss.corners[corner.index]!.lossS))}</p>
      <div role="region" aria-label={m.label_laps()} tabIndex={0} className="mt-3 max-h-80 w-full overflow-y-auto @5xl/workspace:mt-1 @5xl/workspace:max-h-none @5xl/workspace:min-h-0 focus-visible:outline-2 focus-visible:outline-app-accent">
        <table className="w-full text-right tabular-nums text-app-text [&_td]:py-2 [&_th]:py-2 @5xl/workspace:[&_td]:py-1.5 @5xl/workspace:[&_th]:py-1.5 [&_th]:font-normal [&_th]:text-app-text-secondary">
          <thead>
            <tr>
              <td />
              <th scope="col">{m.sessions_col_gap()}</th>
              <th scope="col">{m.time_loss_row_brake()}</th>
              <th scope="col">{m.time_loss_row_slowest()}</th>
            </tr>
          </thead>
          <tbody>
            {[...rows, reference].map(({ id, name, gapS, brakeBeforeApexM, minSpeedMps }) => (
              <tr key={id} className="border-t border-app-border">
                <th scope="row" className="text-left">{name}</th>
                <td className="font-semibold" style={gapS == null ? undefined : { color: gapColor(gapS) }}>{gapS == null ? "" : gapText(gapS)}</td>
                <td>{brakeBeforeApexM == null ? "—" : `${Math.round(brakeBeforeApexM)} m`}</td>
                <td>{Math.round(speed(minSpeedMps))} {speedLabel}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {coaching && corner.lossS >= LINK_FROM_S && (
        <Link to={coaching.to as never} search={coaching.search as never} className="mt-4 inline-flex min-h-9 shrink-0 @5xl/workspace:mt-3 items-center rounded-full bg-app-card-raised px-4 text-app-detail font-medium text-app-text hover:bg-app-selected focus-visible:outline-2 focus-visible:outline-app-accent">
          {m.consistency_fix_corner({ corner: corner.label })}
        </Link>
      )}
    </section>
  );
}
