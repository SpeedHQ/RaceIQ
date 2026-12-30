import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@raceiq/client-ui/tooltip";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { EMPTY_VALUE } from "@raceiq/shared/core/delta-format";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { NotebookPen, Star, X } from "lucide-react";
import { type CSSProperties, memo, type ReactNode } from "react";
import { FOCUS } from "@/components/logbook/styles";
import { LAP_SIDES } from "../CompareLapPicker";
import { Segments } from "./Segments";
import { byLapTime, bySession, canCompareLap, isOthersLap, type LapPair, type LapSort, signedTime } from "./start-laps";

const ROW = "grid grid-cols-[28px_64px_minmax(0,1fr)_70px] items-center gap-x-1.5 px-2.5";
const ROW_WITH_SECTORS = `${ROW} @min-[540px]/laps:grid-cols-[28px_64px_minmax(0,1fr)_repeat(var(--sectors),56px)_70px]`;
const rowClass = (sectors: number) => (sectors > 0 ? ROW_WITH_SECTORS : ROW);

function dateLabel(createdAt: string, withTime: boolean) {
  const date = parseUtcTimestamp(createdAt);
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return new Intl.DateTimeFormat(getLocale(), { day: "numeric", month: "short", year, ...(withTime && { hour: "2-digit", minute: "2-digit" }) }).format(date);
}
export const lapDay = (lap: LapMeta) => dateLabel(lap.createdAt, false);

function OthersTag() {
  return <span className="ml-2 rounded-full bg-app-card-raised px-2 py-0.5 text-app-label text-app-text-secondary">{m.sessions_tab_others()}</span>;
}

function rowName(lap: LapMeta, day: string | null, carName: string | null) {
  return [`${m.compare_lap_label()} ${lap.lapNumber}`, formatLapTime(lap.lapTime), day, carName, !lap.isValid && m.review_invalid_lap(), lap.isFavorite && m.compare_start_favorites()].filter(Boolean).join(", ");
}

function LapNumber({ lap, day, dimmed }: { lap: LapMeta; day: string | null; dimmed: boolean }) {
  return (
    <span aria-hidden="true" className={`pointer-events-none min-w-0 text-app-subtext whitespace-nowrap ${dimmed ? "text-app-text-dim" : ""}`}>
      {m.compare_lap_label()} {lap.lapNumber}{!lap.isValid && <X className="ml-1 inline size-3" />}
      {day && <span className="block text-app-label text-app-text-secondary">{day}</span>}
    </span>
  );
}

function LapNote({ note, onClick }: { note: string; onClick: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger type="button" aria-label={`${m.note_title()}: ${note}`} onClick={onClick}
        className={`pointer-events-auto relative -m-1.5 grid size-7 cursor-pointer place-items-center rounded-full text-app-text-secondary hover:text-app-text ${FOCUS}`}>
        <NotebookPen aria-hidden="true" className="size-[15px]" />
      </TooltipTrigger>
      <TooltipContent className="block break-words whitespace-pre-wrap">{note}</TooltipContent>
    </Tooltip>
  );
}

function LapTime({ lap, carName, dimmed, onNoteClick }: { lap: LapMeta; carName: string | null; dimmed: boolean; onNoteClick: () => void }) {
  return (
    <span className="pointer-events-none min-w-0">
      <span className="flex items-center gap-x-2">
        <span aria-hidden="true" className={`flex ${dimmed ? "text-app-text-dim opacity-60" : ""}`}><DotNumber value={formatLapTime(lap.lapTime)} className="text-app-visualization-value" /></span>
        {lap.isFavorite && <Star aria-hidden="true" className="size-3.5 fill-current" />}
        {lap.notes && <LapNote note={lap.notes} onClick={onNoteClick} />}
      </span>
      {carName !== null && <span aria-hidden="true" className="block truncate text-app-label text-app-text-secondary">{carName}{isOthersLap(lap) && <OthersTag />}</span>}
    </span>
  );
}

function GapToBest({ lap, bestTime }: { lap: LapMeta; bestTime: number | null }) {
  const isBest = lap.isValid && lap.lapTime === bestTime;
  const toBest = !lap.isValid || bestTime === null ? EMPTY_VALUE : signedTime(lap.lapTime - bestTime);
  return <span className={`pointer-events-none text-right text-app-detail tabular-nums ${isBest ? "text-[var(--lap-record)]" : ""}`}>{isBest ? m.label_best() : toBest}</span>;
}

/** The row's own button lies under its content, so the note can open on its own. */
const LapRow = memo(function LapRow({ lap, side, bestTime, sectors, carName, showsSession, onPick }: {
  lap: LapMeta;
  side: "a" | "b" | null;
  bestTime: number | null;
  sectors: number;
  carName: string;
  /** Names the day and the car, where rows are not grouped by session. */
  showsSession: boolean;
  onPick: (lap: LapMeta) => void;
}) {
  const comparable = canCompareLap(lap);
  const dimmed = !lap.isValid || !comparable;
  const day = showsSession ? lapDay(lap) : null;
  const shownCar = showsSession ? carName : null;
  return (
    <li className={`relative min-h-[46px] rounded-[14px] py-1 [contain-intrinsic-size:auto_46px] [content-visibility:auto] ${rowClass(sectors)} ${side ? "bg-app-selected" : ""}`} style={{ "--sectors": sectors } as CSSProperties}>
      <button type="button" aria-label={rowName(lap, day, shownCar)} aria-pressed={side !== null} disabled={!comparable} title={comparable ? undefined : m.compare_start_not_ready()} onClick={() => onPick(lap)}
        className={`absolute inset-0 cursor-pointer rounded-[14px] outline-offset-[-2px] hover:bg-app-surface-hover/40 focus-visible:outline-2 focus-visible:outline-app-accent disabled:cursor-not-allowed disabled:hover:bg-transparent`} />
      <span aria-hidden="true" className="pointer-events-none">
        {side && <span className={`grid size-[26px] place-items-center rounded-full text-app-detail font-bold text-app-on-filled ${LAP_SIDES[side].badgeClass}`}>{LAP_SIDES[side].badge}</span>}
      </span>
      <LapNumber lap={lap} day={day} dimmed={dimmed} />
      <LapTime lap={lap} carName={shownCar} dimmed={dimmed} onNoteClick={() => { if (comparable) onPick(lap); }} />
      {Array.from({ length: sectors }, (_, index) => {
        const time = lap.sectorTimes?.[index];
        return <span key={index} className="pointer-events-none hidden text-right text-app-detail tabular-nums text-app-text-secondary @min-[540px]/laps:block">{time ? time.toFixed(3) : EMPTY_VALUE}</span>;
      })}
      <GapToBest lap={lap} bestTime={bestTime} />
    </li>
  );
});

/** Games with many timing points would leave no room for the lap times. */
const MOST_SECTORS = 4;
export function sectorCount(laps: readonly LapMeta[]): number {
  const count = laps.reduce((most, lap) => Math.max(most, lap.sectorTimes?.length ?? 0), 0);
  return count > MOST_SECTORS ? 0 : count;
}

export function StartLapList({ laps, carNames, pair, bestTime, sectors, sort, onSortChange, filterNote, empty, onPick }: {
  laps: readonly LapMeta[];
  carNames: Map<string, string>;
  pair: LapPair;
  bestTime: number | null;
  sectors: number;
  sort: LapSort;
  onSortChange: (sort: LapSort) => void;
  /** The way back to all laps, beside the title. */
  filterNote: ReactNode;
  /** Shown when no lap is left. */
  empty: ReactNode;
  onPick: (lap: LapMeta) => void;
}) {
  const { base, target } = pair;
  const title = base && target ? m.label_laps() : base || target ? m.compare_start_second() : m.compare_page_select_two_laps_title();
  const nameOf = (lap: LapMeta) => carNames.get(lap.carId) || `${m.compare_car_fallback()} ${lap.carId}`;
  const row = (lap: LapMeta, showsSession: boolean) => (
    <LapRow key={lap.id} lap={lap} side={lap.id === base?.id ? "a" : lap.id === target?.id ? "b" : null} bestTime={bestTime} sectors={sectors} carName={nameOf(lap)} showsSession={showsSession} onPick={onPick} />
  );
  return (
    <section aria-labelledby="compare-start-laps" className="flex max-h-[36rem] min-h-0 min-w-0 flex-col rounded-app-card bg-app-card px-2 pt-4 pb-2 [container:laps_/_inline-size] @5xl/workspace:max-h-none">
      <div className="flex min-h-6 flex-wrap items-center gap-x-3.5 gap-y-1 px-2.5">
        <h2 id="compare-start-laps" className="text-app-title leading-6 font-semibold whitespace-nowrap">{title}</h2>
        {filterNote}
        <Segments label={m.compare_start_sort()} value={sort} onChange={onSortChange} className="-my-1.5 ml-auto h-[34px] bg-app-bg"
          options={[["newest", m.compare_start_newest()], ["fastest", m.compare_start_fastest()]]} />
      </div>
      {laps.length === 0 ? empty : <>
        <div aria-hidden="true" className={`pt-4 pb-1.5 text-app-detail text-app-text-secondary ${rowClass(sectors)}`} style={{ "--sectors": sectors } as CSSProperties}>
          <span className="col-span-3" />
          {Array.from({ length: sectors }, (_, index) => <span key={index} className="hidden text-right @min-[540px]/laps:block">{m.review_sector({ sector: index + 1 })}</span>)}
          <span className="text-right">{m.compare_start_to_best()}</span>
        </div>
        <TooltipProvider>
          <div data-testid="compare-start-laps" className="min-h-0 flex-1 overflow-y-auto pb-2 [scrollbar-gutter:stable] [scrollbar-width:thin]">
            {sort === "fastest"
              ? <ul>{byLapTime(laps).map((lap) => row(lap, true))}</ul>
              : bySession(laps).map((session) => {
                const first = session[0]!;
                return (
                  <section key={first.sessionId} className="mt-3 first:mt-0">
                    <h3 className="px-2.5 text-app-detail font-semibold">{dateLabel(first.createdAt, true)}<span className="ml-2.5 font-normal text-app-text-secondary">{nameOf(first)}</span>{isOthersLap(first) && <OthersTag />}</h3>
                    <ul>{session.map((lap) => row(lap, false))}</ul>
                  </section>
                );
              })}
          </div>
        </TooltipProvider>
      </>}
    </section>
  );
}
