import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";

export type SessionsEmptyState = { message: string; clearFilters: (() => void) | null };

export function SessionsEmpty({ message, clearFilters }: SessionsEmptyState) {
  if (!clearFilters) return <div className="ses-empty"><h2>{message}</h2></div>;
  return (
    <div className="ses-empty">
      <h2>{m.sessions_no_match()}</h2>
      <p>{m.sessions_no_match_hint()}</p>
      <p><Button className="ses-btn" onClick={clearFilters}>{m.sessions_clear_filters()}</Button></p>
    </div>
  );
}
