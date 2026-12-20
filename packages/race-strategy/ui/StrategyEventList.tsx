import { useRaceStrategyHost } from "./host";
import { useStrategyEvents } from "./useStrategyEvents";
import { liveMessages, strategyEventText } from "./live-messages";

export function StrategyEventList({ sessionId, testId, itemTestId, limit }: { sessionId: number | null; testId: string; itemTestId: string; limit?: number }) {
  const events = useStrategyEvents(sessionId);
  const { m: rawM } = useRaceStrategyHost();
  const m = liveMessages(rawM);
  if (events.length === 0) return null;
  const newestFirst = [...events].sort((left, right) => right.id - left.id);
  const shown = limit == null ? newestFirst : newestFirst.slice(0, limit);
  return <div data-testid={testId} className="min-w-0 space-y-1">
    <p className="text-xs font-semibold text-app-text">{m.strategy_events_title()}</p>
    <ul className="space-y-1 text-xs">
      {shown.map((event) => <li key={event.id} data-testid={itemTestId} data-event-key={event.eventKey} data-event-id={event.id} data-severity={event.severity} className="flex flex-wrap gap-x-2 text-app-text-secondary">
        <span className="font-medium text-app-text">{m.race_plan_live_pit_lap({ lap: event.lap })}</span>
        <span>{strategyEventText(event, m)}</span>
      </li>)}
    </ul>
  </div>;
}
