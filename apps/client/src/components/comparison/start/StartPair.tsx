import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { ArrowRight, NotebookPen } from "lucide-react";
import type { ReactNode } from "react";
import { FOCUS } from "@/components/logbook/styles";
import { LAP_SIDES } from "../CompareLapPicker";
import { lapDay } from "./StartLapList";
import { type LapPair, signedTime } from "./start-laps";

const SIDE_TEXT = {
  a: { title: () => m.compare_start_base(), hint: () => m.compare_start_base_hint(), empty: () => m.compare_start_base_empty() },
  b: { title: () => m.compare_start_target(), hint: () => m.compare_start_target_hint(), empty: () => m.compare_start_target_empty() },
} as const;

/** Two lap times beside each other need a smaller size on a phone. */
const LAP_TIME = "text-app-visualization-value @min-[340px]/pair:text-app-visualization-emphasis";

const gapColor = (seconds: number) => (Math.abs(seconds) < 0.0005 ? "text-app-text" : seconds < 0 ? "text-[var(--delta-gain)]" : "text-[var(--delta-loss)]");

function PickedLap({ side, lap, carName }: { side: "a" | "b"; lap: LapMeta | null; carName: string | undefined }) {
  const text = SIDE_TEXT[side];
  return (
    <div data-testid={`compare-start-${side}`} className="grid min-w-0 content-start gap-1">
      <div className="mb-1.5 flex min-w-0 items-center gap-2.5">
        <span aria-hidden="true" className={`grid size-[26px] shrink-0 place-items-center rounded-full text-app-detail font-bold text-app-on-filled ${LAP_SIDES[side].badgeClass}`}>{LAP_SIDES[side].badge}</span>
        <div className="min-w-0 leading-tight">
          <h3 className="text-app-body font-semibold">{text.title()}</h3>
          <p title={lap ? carName : undefined} className="truncate text-app-detail text-app-text-secondary">{lap ? carName : text.hint()}</p>
        </div>
      </div>
      {lap
        ? <span className="block"><DotNumber value={formatLapTime(lap.lapTime)} className={LAP_TIME} /></span>
        : <span aria-hidden="true" className="block text-app-text opacity-15"><DotNumber value="0:00.000" className={LAP_TIME} /></span>}
      <p className="text-app-detail text-app-text-secondary">{lap ? `${m.compare_lap_label()} ${lap.lapNumber} · ${lapDay(lap)}` : text.empty()}</p>
      <p className="mt-1.5 flex min-h-[2.5rem] gap-2 text-app-detail">
        {lap?.notes && <><NotebookPen role="img" aria-label={m.note_title()} className="mt-0.5 size-[15px] shrink-0 text-app-text-secondary" /><span title={lap.notes} className="line-clamp-2 min-w-0 break-words">{lap.notes}</span></>}
      </p>
    </div>
  );
}

function sectorGap(base: LapMeta | null, target: LapMeta | null, index: number): number | null {
  const own = base?.sectorTimes?.[index], reference = target?.sectorTimes?.[index];
  return own && reference ? own - reference : null;
}

/** The picked laps with the gap between them. It keeps its layout while laps are picked. */
export function StartPair({ pair: { base, target }, carNames, sectors, map, onCompare }: { pair: LapPair; carNames: Map<string, string>; sectors: number; map: ReactNode; onCompare: () => void }) {
  const gap = base && target ? base.lapTime - target.lapTime : null;
  const ready = gap !== null;
  return (
    <section aria-label={m.label_compare()} className="flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto rounded-app-card bg-app-card px-[22px] py-5 [container:pair_/_inline-size] [scrollbar-width:thin]">
      <div className="relative min-h-[13rem] flex-1 @5xl/workspace:min-h-[9.5rem]">{map}</div>
      <div role="status" className="grid gap-1.5">
        <p className="text-app-subtext text-app-text-secondary">{gap === null ? m.sessions_col_gap() : gap < 0 ? m.compare_start_base_faster() : m.compare_start_target_faster()}</p>
        {gap === null
          ? <span aria-hidden="true" className="text-app-text opacity-15"><DotNumber value="0.000" className="text-compare-gap" /></span>
          : <span className={gapColor(gap)}><DotNumber value={Math.abs(gap).toFixed(3)} className="text-compare-gap" /></span>}
      </div>
      <div className="grid grid-cols-2 gap-x-5">
        <PickedLap side="a" lap={base} carName={base ? carNames.get(base.carId) : undefined} />
        <PickedLap side="b" lap={target} carName={target ? carNames.get(target.carId) : undefined} />
      </div>
      {sectors > 0 && (
        <dl className="grid auto-cols-fr grid-flow-col gap-x-4 border-t border-app-border pt-3.5">
          {Array.from({ length: sectors }, (_, index) => {
            const difference = sectorGap(base, target, index);
            return (
              <div key={index} className="min-w-0">
                <dt className="truncate text-app-detail text-app-text-secondary">{m.review_sector({ sector: index + 1 })}</dt>
                <dd className={`text-app-title font-semibold tabular-nums ${difference === null ? "" : gapColor(difference)}`}>{signedTime(difference)}</dd>
              </div>
            );
          })}
        </dl>
      )}
      <button type="button" disabled={!ready} onClick={onCompare}
        className={`flex h-11 shrink-0 cursor-pointer items-center gap-2.5 self-start rounded-full px-5 text-app-subtext font-semibold ${FOCUS} ${ready ? "bg-app-text text-app-on-filled hover:opacity-90" : "cursor-not-allowed bg-app-card-raised text-app-text-secondary"}`}>
        {m.sessions_compare_laps()}<ArrowRight aria-hidden="true" className="size-4" />
      </button>
    </section>
  );
}
