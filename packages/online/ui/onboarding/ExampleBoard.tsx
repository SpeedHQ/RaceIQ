import { useOnlineHost } from "../hooks/raceiq-online";

const LAPS = [
  { rank: 5, name: "J. Brandt", gap: "+0.988", time: "2:19.438" },
  { rank: 6, name: "Pellini", gap: "+1.203", time: "2:19.653" },
  { rank: 7, name: "Hadley", gap: "+1.517", time: "2:19.967" },
  { rank: 8, name: null, gap: "+1.844", time: "2:20.294" },
  { rank: 9, name: "Corrigan", gap: "+1.902", time: "2:20.352" },
] as const;

/** Sample places on a leaderboard. The row without a name is the driver's own. */
export function ExampleBoard() {
  const { m } = useOnlineHost();
  return (
    <ol className="rounded-3xl bg-app-bg p-2 @min-[640px]/onboarding:p-4">
      {LAPS.map(({ rank, name, gap, time }) => {
        const shownName = name ?? m.lap_pace_you();
        return (
          <li key={rank} className={`flex min-h-13 items-center gap-3 rounded-xl px-3 ${name ? "" : "bg-app-selected"}`}>
            <span className="w-5 text-right text-app-subtext text-app-text-secondary tabular-nums">{rank}</span>
            <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full bg-app-card-raised text-app-subtext font-semibold text-app-text">{shownName.replace(/^.\. /, "")[0]}</span>
            <span className="min-w-0 flex-1 truncate text-app-body font-semibold text-app-text">{shownName}</span>
            <span className="hidden text-app-subtext text-app-text-secondary tabular-nums @min-[640px]/onboarding:inline">{gap}</span>
            <span className="text-app-body font-semibold text-app-text tabular-nums">{time}</span>
          </li>
        );
      })}
    </ol>
  );
}
