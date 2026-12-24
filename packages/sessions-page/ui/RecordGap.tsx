import { useSessionsPageHost } from "./host";

export function RecordGap({ best, record }: { best: number; record: number | undefined }) {
  const { m } = useSessionsPageHost();
  if (record === undefined || best < record) return null;
  if (best === record) return <small className="ses-best">{m.sessions_event_record()}</small>;
  return <small>{m.sessions_event_gap({ gap: `+${((Math.round(best * 1000) - Math.round(record * 1000)) / 1000).toFixed(3)}` })}</small>;
}
