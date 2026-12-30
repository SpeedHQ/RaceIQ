import { m } from "@raceiq/client-platform/messages";

const SECTOR_TIMES = ["26.904", "31.275", "26.139"];

/** Sample sector times, with the lap time in front when there is one. */
export function SectorTimes({ lapTime }: { lapTime?: string }) {
  const sectors = SECTOR_TIMES.map((time, index) => ({ label: m.tunes_sector_title({ number: index + 1 }), time }));
  const times = lapTime ? [{ label: m.label_lap(), time: lapTime }, ...sectors] : sectors;
  return (
    <dl className="mt-6 grid grid-cols-2 gap-3.5 @min-[640px]/onboarding:mt-10 @min-[640px]/onboarding:grid-flow-col @min-[640px]/onboarding:auto-cols-fr @min-[640px]/onboarding:grid-cols-none">
      {times.map(({ label, time }) => (
        <div key={label}>
          <dt className="text-app-subtext text-app-text-secondary">{label}</dt>
          <dd className="text-2xl font-semibold tabular-nums text-app-text">{time}</dd>
        </div>
      ))}
    </dl>
  );
}
