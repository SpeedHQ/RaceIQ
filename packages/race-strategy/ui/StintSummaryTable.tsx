import type { GameId } from "@raceiq/shared/games/ids";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import { m } from "@raceiq/client-platform/messages";
import { useStrategyStints } from "./stint-strategy";
import { formatLapSeconds, fuelValueText, useStrategyFormat } from "./strategy-format";
import { useSupportsStrategy } from "./strategy-support";

type StintSource = { sessionId: number; /** Names the session next to its stints. */ label?: string };
type CollectedStints = { rows: { stint: StintSummary; label?: string }[]; isLoading: boolean; isError: boolean };

const NOTHING_COLLECTED: CollectedStints = { rows: [], isLoading: false, isError: false };

/** The stints of one or more recordings in one table: laps, average lap and fuel per lap. */
export function StintSummaryTable({ gameId, sources, className }: { gameId: GameId | null; sources: readonly StintSource[]; className?: string }) {
  const supportsStrategy = useSupportsStrategy();
  const [first, ...rest] = sources;
  if (!supportsStrategy || !gameId || !first) return null;
  return <div className={className}><StintCollector gameId={gameId} source={first} rest={rest} collected={NOTHING_COLLECTED} /></div>;
}

/** Reads one recording and hands its stints to the next collector, because one component can only call a fixed number of queries. */
function StintCollector({ gameId, source, rest, collected }: { gameId: GameId; source: StintSource; rest: readonly StintSource[]; collected: CollectedStints }) {
  const { data, isLoading, isError } = useStrategyStints(gameId, source.sessionId);
  const stints = data?.stints.filter((stint) => stint.firstLapNumber !== null) ?? [];
  const next: CollectedStints = {
    rows: [...collected.rows, ...stints.map((stint) => ({ stint, label: source.label }))],
    isLoading: collected.isLoading || isLoading,
    isError: collected.isError || (isError && !data),
  };
  const [following, ...remaining] = rest;
  return following ? <StintCollector gameId={gameId} source={following} rest={remaining} collected={next} /> : <StintRows {...next} />;
}

function StintRows({ rows, isLoading, isError }: CollectedStints) {
  if (isLoading) return null;
  if (rows.length === 0) return <p className="text-app-subtext text-app-text-secondary">{isError ? m.strategy_stints_error() : m.strategy_stints_empty()}</p>;
  return (
    <table className="w-full text-right text-app-subtext tabular-nums">
      <thead className="text-app-detail text-app-text-secondary">
        <tr>
          <th scope="col" className="pb-2 text-left font-normal">{m.strategy_stint({ ordinal: "" }).trim()}</th>
          <th scope="col" className="pb-2 font-normal">{m.label_laps()}</th>
          <th scope="col" className="pb-2 font-normal">{m.strategy_average_lap()}</th>
          <th scope="col" className="pb-2 font-normal">{m.strategy_fuel_rate()}</th>
        </tr>
      </thead>
      <tbody>{rows.map(({ stint, label }) => <StintRow key={`${stint.sessionId}-${stint.id}`} stint={stint} label={label} />)}</tbody>
    </table>
  );
}

function StintRow({ stint, label }: { stint: StintSummary; label?: string }) {
  const { strategyFuelUsedText } = useStrategyFormat();
  const { value } = stint.fuel;
  const fuel = value !== null && stint.fuelUnit === "L" ? strategyFuelUsedText(value, "L") : fuelValueText(value, "tankFraction", m);
  return (
    <tr className="border-t border-app-border">
      <th scope="row" className="py-2 text-left font-semibold">
        {m.strategy_stint({ ordinal: stint.ordinal })}
        {label && <> <span className="ml-1 font-normal text-app-text-secondary">{label}</span></>}
      </th>
      <td className="py-2">{stint.firstLapNumber}–{stint.lastLapNumber ?? "?"}</td>
      <td className="py-2 font-semibold">{stint.averageLapSeconds === null ? "—" : formatLapSeconds(stint.averageLapSeconds)}</td>
      <td className="py-2">{fuel}</td>
    </tr>
  );
}
