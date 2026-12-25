import { useSessionsPageHost } from "./host";

export function useCountLabels() {
  const { m } = useSessionsPageHost();
  return {
    events: (count: number) => count === 1 ? m.sessions_event_count_one() : m.sessions_event_count({ count }),
    sessions: (count: number) => count === 1 ? m.sessions_session_count_one() : m.sessions_session_count({ count }),
    laps: (count: number) => count === 1 ? m.sessions_lap_count_one() : m.sessions_lap_count({ count }),
  };
}
