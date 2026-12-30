import type { LiveSectorData } from "@raceiq/shared/racing/live/types";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { sectorNames, sectorSplit, useSectorSounds } from "@raceiq/client-ui/sector-times";
import { changeColor, signed } from "@raceiq/session-analyse/ui";
import { CARD } from "../tune/browser/styles";

const SECTORS_BEFORE_DATA = 3;

function runningTime(seconds: number): string {
  const tenths = Math.floor(seconds * 10);
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
}

const UNDRIVEN = { color: "var(--app-border)", isActive: false, current: 0, deltaText: "", deltaColor: undefined, timeColor: undefined };

function Sector({ name, index, sectors }: { name: string; index: number; sectors: LiveSectorData | null }) {
  const { color, isActive, current, deltaText, deltaColor, timeColor } = sectors ? sectorSplit(sectors, index) : UNDRIVEN;
  return (
    <div className="min-w-0 rounded-2xl bg-app-card-raised px-3.5 py-2">
      <dt className="flex items-center gap-2 text-app-detail text-app-text-muted">
        <span aria-hidden="true" className="h-1 w-5 rounded-full" style={{ background: color }} />
        {name}
      </dt>
      <dd className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
        <span className="text-app-title font-semibold" style={{ color: isActive ? "var(--app-accent)" : timeColor }}>{current > 0 ? formatLapTime(current) : "—"}</span>
        {deltaText && <span className="text-app-detail" style={{ color: deltaColor }}>{deltaText}</span>}
      </dd>
    </div>
  );
}

/** The lap being driven: its running time, the gap to the best lap and its sectors. */
export function LiveLapInfo({ sectors, currentLap, currentLapS, run }: { sectors: LiveSectorData | null; currentLap: number | null; currentLapS: number | null; run: number | null }) {
  useSectorSounds(sectors);
  const title = currentLap == null ? m.tunes_current_lap() : run == null ? m.tunes_lap_number({ number: currentLap }) : m.experiment_test_run_lap({ run, lap: currentLap });
  const delta = currentLapS != null && sectors && sectors.bestLapTime > 0 ? sectors.deltaToBest : null;
  return (
    <section aria-label={m.tunes_current_lap()} className={`${CARD} shrink-0 px-4.5 pt-4 pb-4.5`}>
      <h2 className="text-app-heading font-medium text-app-text">{title}</h2>
      <p className="my-3 flex min-h-11 flex-wrap items-end gap-x-4.5 gap-y-1">
        <DotNumber value={runningTime(currentLapS ?? 0)} className={`text-logbook-figure ${currentLapS == null ? "text-app-text-dim" : "text-app-text"}`} />
        {delta != null && <span className="text-app-subtext text-app-text-muted"><b className="text-app-title font-semibold" style={{ color: changeColor(delta) }}>{signed(delta, 2)}</b> {m.experiment_test_to_best()}</span>}
      </p>
      <dl className="grid grid-cols-3 gap-2">
        {sectorNames(sectors?.sectorCount ?? SECTORS_BEFORE_DATA).map((name, index) => <Sector key={name} name={name} index={index} sectors={sectors} />)}
      </dl>
    </section>
  );
}
