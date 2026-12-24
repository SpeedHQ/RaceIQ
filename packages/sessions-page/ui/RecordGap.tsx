import { useSessionsPageHost } from "./host";

export function RecordGap({ best, record }: { best: number | null; record: number | undefined }) {
  const { m } = useSessionsPageHost();
  if (!best || record === undefined || best < record) return null;
  if (best === record) return <p className="font-sans text-app-label text-(--lap-record)">{m.sessions_event_record()}</p>;
  return <p className="font-sans text-app-label text-app-text/90">{m.sessions_event_gap({ gap: `+${((Math.round(best * 1000) - Math.round(record * 1000)) / 1000).toFixed(3)}` })}</p>;
}
