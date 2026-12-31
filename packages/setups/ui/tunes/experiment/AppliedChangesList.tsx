import { parseTestChanges } from "@raceiq/shared/racing/experiments/test-changes";
import { m } from "@raceiq/client-platform/messages";

const known = (value: number) => (Number.isNaN(value) ? "—" : value);

/** The setup changes or drills that made a version. */
export function AppliedChangesList({ json }: { json: string | null }) {
  const changes = parseTestChanges(json);
  if (changes.length === 0) return <p className="text-app-detail text-app-text-muted">{m.experiment_no_changes_recorded()}</p>;
  return (
    <ul className="grid gap-2">
      {changes.map((change) => {
        const [title, value, note] = change.kind === "drill" ? [change.title, change.corners.join(", "), change.instruction] : [change.component, `${known(change.from)} → ${known(change.to)}`, change.reason];
        return (
          <li key={`${title}-${value}`} className="rounded-2xl bg-app-card-raised px-3.5 py-2.5">
            <p className="flex flex-wrap justify-between gap-x-4 text-app-subtext text-app-text">
              {title}
              <b className="font-semibold tabular-nums">{value}</b>
            </p>
            {note && <p className="mt-0.5 text-app-detail text-app-text-muted">{note}</p>}
          </li>
        );
      })}
    </ul>
  );
}
