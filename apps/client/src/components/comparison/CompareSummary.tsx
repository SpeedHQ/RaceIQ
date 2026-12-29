import type { LapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import type { LapReplayParts } from "@raceiq/client-platform/hooks/replay-parts";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { CornerList, cornerColor, LossCharts, LossStatus, UnrecordedNote, useCornerReading, useLapLoss } from "@raceiq/session-analyse/ui";
import { EMPTY_VALUE, formatSignedSeconds } from "@raceiq/shared/core/delta-format";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { ChevronDown } from "lucide-react";
import { type ComponentProps, memo, type ReactNode, type Ref, useCallback, useImperativeHandle, useMemo, useState } from "react";
import { TimeDelta } from "@/components/TimeDelta";
import { CompareLapPicker, LAP_SIDES, type LapSide, lapSideCarName } from "./CompareLapPicker";
import { CompareLapTotals } from "./CompareLapTotals";
import { CompareSegmentTable } from "./CompareSegmentTable";
import { CompareSummaryMap } from "./CompareSummaryMap";
import type { SegmentTiming } from "./CompareTrackMap";
import { ReferenceModeToggle } from "./ComparisonSelectors";
import type { MapMode } from "./compare-map-modes";

type CornerLoss = LapLoss["corners"][number];

const LEVEL_S = 0.02;
const NAMED_CORNERS = 3;
const CARD = "min-w-0 rounded-app-card bg-app-card px-5 py-4 @5xl/workspace:px-[22px] @5xl/workspace:py-5";

const gapColor = (seconds: number) => (seconds === 0 ? "text-app-text" : seconds < 0 ? "text-[var(--delta-gain)]" : "text-[var(--delta-loss)]");
const roundedGap = (a: number, b: number) => Math.round((a - b) * 1000) / 1000;

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={CARD}>
      <h2 className="mb-3 text-app-heading font-semibold text-app-text">{title}</h2>
      {children}
    </section>
  );
}

function LapPoster({ side, faster, ...picker }: Omit<ComponentProps<typeof CompareLapPicker>, "trigger" | "triggerClass"> & { faster: boolean }) {
  const { lap } = picker;
  const { badge, badgeClass, label, carLabel } = LAP_SIDES[side];
  return (
    <div className="grid min-w-0 justify-items-start">
      <CompareLapPicker {...picker} side={side}
        triggerClass="group grid max-w-full min-w-0 cursor-pointer justify-items-start gap-1 rounded-[14px] text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-app-accent"
        trigger={<>
          <span className="flex max-w-full min-w-0 items-center gap-2.5 text-app-heading font-semibold text-app-text group-hover:underline group-hover:underline-offset-3">
            <span className={`grid size-[26px] shrink-0 place-items-center rounded-full text-app-detail font-bold text-app-on-filled ${badgeClass}`}>{badge}</span>
            <span className="truncate">{lapSideCarName(picker) ?? carLabel()}</span>
            <ChevronDown size={14} aria-hidden="true" className="shrink-0" />
          </span>
          {lap && <span className={faster ? "max-w-full text-[var(--status-success)]" : "max-w-full text-app-text"}><DotNumber value={formatLapTime(lap.lapTime)} className="text-app-instrument-value" /></span>}
          <span className="text-app-subtext text-app-text-secondary">
            {lap ? `${m.compare_lap_label()} ${lap.lapNumber} · ${parseUtcTimestamp(lap.createdAt).toLocaleDateString(getLocale(), { dateStyle: "medium" })}` : label()}
          </span>
        </>} />
      {faster && <span className="sr-only">{m.compare_ui_better()}</span>}
    </div>
  );
}

/** The corners of a sentence, in the reader's own way of writing a list. */
function CornerNames({ sentence, corners }: { sentence: (inputs: { corners: string }) => string; corners: readonly CornerLoss[] }) {
  if (corners.length === 0) return null;
  const [before, after] = sentence({ corners: "\n" }).split("\n");
  let next = 0;
  return <>
    {before}
    {new Intl.ListFormat(getLocale(), { type: "conjunction" }).formatToParts(corners.map(({ label }) => label)).map(({ type, value }, index) => {
      if (type === "literal") return value;
      return <strong key={index} className="font-semibold" style={{ color: cornerColor(corners[next++]!) }}>{value}</strong>;
    })}
    {after}{" "}
  </>;
}

function LapVerdict({ a, b, loss }: { a: LapMeta; b: LapMeta; loss: LapLoss | null }) {
  const gap = roundedGap(a.lapTime, b.lapTime);
  const ranked = [...(loss?.corners ?? [])].sort((first, second) => first.lossS - second.lossS);
  const gained = ranked.filter(({ lossS }) => lossS < -LEVEL_S).slice(0, NAMED_CORNERS);
  const lost = ranked.filter(({ lossS }) => lossS > LEVEL_S).reverse().slice(0, NAMED_CORNERS);
  return (
    <div data-testid="compare-summary-gap" className="grid min-w-0 grid-cols-1 gap-2.5">
      <p className="text-app-title text-app-text-secondary">{gap === 0 ? m.compare_summary_equal() : gap < 0 ? m.compare_summary_a_faster() : m.compare_summary_b_faster()}</p>
      <div className={gapColor(gap)}><DotNumber value={`${Math.abs(gap).toFixed(3)} s`} className="text-app-instrument-primary" /></div>
      {gained.length + lost.length > 0 && <p className="max-w-[30em] text-app-visualization-value leading-snug text-balance text-app-text">
        <CornerNames sentence={m.compare_summary_gained} corners={gained} />
        <CornerNames sentence={m.compare_summary_lost} corners={lost} />
      </p>}
      {loss && <UnrecordedNote loss={loss} />}
    </div>
  );
}

const sectorTime = (value: number | undefined) => (value != null && Number.isFinite(value) && value > 0 ? value : null);

function SectorGaps({ a, b }: { a: LapMeta; b: LapMeta }) {
  const sectors = Array.from({ length: Math.max(a.sectorTimes?.length ?? 0, b.sectorTimes?.length ?? 0) }, (_, index) => ({ sector: index + 1, timeA: sectorTime(a.sectorTimes?.[index]), timeB: sectorTime(b.sectorTimes?.[index]) }))
    .filter(({ timeA, timeB }) => timeA !== null || timeB !== null);
  if (sectors.length === 0) return null;
  return (
    <ul aria-label={m.review_sectors()} className="grid grid-cols-1 gap-x-7 gap-y-3.5 border-t border-app-border pt-4 @md/verdict:grid-cols-3">
      {sectors.map(({ sector, timeA, timeB }) => {
        const gap = timeA === null || timeB === null ? null : roundedGap(timeA, timeB);
        return (
          <li key={sector} className="grid min-w-0 content-start gap-1.5">
            <span className="text-app-subtext text-app-text-secondary">{m.review_sector({ sector })}</span>
            <span className={gap === null ? "text-app-text-dim" : gapColor(gap)}><DotNumber value={formatSignedSeconds(gap)} className="text-app-visualization-emphasis" /></span>
            <span className="flex flex-wrap gap-x-4 text-app-subtext tabular-nums text-app-text-secondary">
              <span><b className="mr-1.5 text-comparison-lap-a">A</b>{timeA?.toFixed(3) ?? EMPTY_VALUE}</span>
              <span><b className="mr-1.5 text-comparison-lap-b">B</b>{timeB?.toFixed(3) ?? EMPTY_VALUE}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

const GapChart = memo(function GapChart({ comparison, onCursorMove }: { comparison: ComparisonData; onCursorMove: (distance: number | null) => void }) {
  const timeDelta = useMemo(() => comparison.timeDelta.map((delta) => -delta), [comparison.timeDelta]);
  return (
    <Card title={m.compare_summary_gap_chart()}>
      <TimeDelta distances={comparison.traces.distance} timeDelta={timeDelta} height={160} onCursorMove={onCursorMove} />
    </Card>
  );
});

function BiggestLoss({ corner, gameId }: { corner: CornerLoss; gameId: GameId }) {
  const { headline, rows } = useCornerReading(corner, gameId);
  return (
    <Card title={m.compare_summary_biggest_loss({ corner: corner.label })}>
      <div style={{ color: cornerColor(corner) }}><DotNumber value={formatSignedSeconds(corner.lossS, 2)} className="text-app-instrument-value" /></div>
      <p className="mt-3 text-app-title font-semibold text-app-text">{headline}</p>
      <table data-static-headers="" className="mt-2 w-full text-app-subtext tabular-nums text-app-text">
        <thead>
          <tr>
            <td />
            <th scope="col" className="py-1.5 text-right font-semibold text-comparison-lap-a"><span className="sr-only">{m.compare_lap_a()}</span><span aria-hidden="true">A</span></th>
            <th scope="col" className="py-1.5 text-right font-semibold text-comparison-lap-b"><span className="sr-only">{m.compare_lap_b()}</span><span aria-hidden="true">B</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, own, reference]) => (
            <tr key={label} className="border-t border-app-border">
              <th scope="row" className="py-2 text-left font-normal text-app-text-secondary">{label}</th>
              <td className="py-2 text-right">{own}</td>
              <td className="py-2 text-right">{reference}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

export interface CompareSummaryHandle {
  jumpToFrac: (frac: number) => void;
}

/** The first page of a comparison: who was faster, where, and by how much. */
export function CompareSummary({ ref, gameId, lapA, lapB, reference, comparison, notice, replays, segments, onDistanceChange, onOpenTimeLoss, report, className }: {
  ref?: Ref<CompareSummaryHandle>;
  gameId: GameId;
  lapA: LapSide;
  lapB: LapSide;
  /** Where lap B can come from, in games that also record opponents. */
  reference?: ComponentProps<typeof ReferenceModeToggle>;
  /** Missing until two different laps can be compared. */
  comparison: ComparisonData | undefined;
  /** What is needed before there is a comparison. */
  notice: ReactNode;
  replays: { a: LapReplayParts; b: LapReplayParts };
  segments: SegmentTiming[];
  onDistanceChange: (distance: number | null) => void;
  onOpenTimeLoss: () => void;
  /** The button for the AI report on this pair. */
  report?: ReactNode;
  className?: string;
}) {
  const [mapMode, setMapMode] = useState<MapMode>("time");
  const [cursor, setCursor] = useState<number | null>(null);
  const a = comparison?.lapA, b = comparison?.lapB;
  const { set, failed, retry, edges, loss } = useLapLoss({ gameId, trackId: a?.trackId, routeId: a?.freeRoamRun?.routeId, lapId: a?.id ?? 0, refId: b?.id ?? null });
  const moveCursor = useCallback((index: number | null) => {
    setCursor(index);
    onDistanceChange(index === null ? null : set?.distanceMeters[index] ?? null);
  }, [set, onDistanceChange]);
  const moveFromGapChart = useCallback((distance: number | null) => {
    if (!set) return;
    moveCursor(distance === null ? null : Math.max(0, Math.min(set.distanceMeters.length - 1, Math.round((distance - set.distanceStartMeters) / set.stepMeters))));
  }, [set, moveCursor]);
  useImperativeHandle(ref, () => ({
    jumpToFrac: (frac) => {
      if (set) setCursor(Math.max(0, Math.min(set.distanceMeters.length - 1, Math.round(frac * (set.distanceMeters.length - 1)))));
    },
  }), [set]);
  const byTime = useMemo(() => loss && { ...loss, corners: [...loss.corners].sort((first, second) => first.lossS - second.lossS) }, [loss]);
  const worst = byTime?.corners.at(-1);
  const gap = a && b ? roundedGap(a.lapTime, b.lapTime) : 0;

  return (
    <div id="compare-body-summary" role="tabpanel" aria-labelledby="compare-tab-summary" className={className}>
      <div className="grid min-w-0 grid-cols-1 content-center gap-x-[30px] gap-y-6 pb-6 @5xl/workspace:min-h-[max(28.875rem,calc(100cqh-18.125rem))] @5xl/workspace:grid-cols-2">
        <div className="@container/verdict grid min-w-0 grid-cols-1 content-center gap-6">
          {a && b && <LapVerdict a={a} b={b} loss={loss} />}
          <div className="grid min-w-0 grid-cols-1 gap-x-7 gap-y-5 @lg/verdict:grid-cols-2">
            <LapPoster {...lapA} side="a" faster={gap < 0} />
            <LapPoster {...lapB} side="b" faster={gap > 0}>{reference && <ReferenceModeToggle {...reference} />}</LapPoster>
          </div>
          {a && b && <SectorGaps a={a} b={b} />}
        </div>
        {notice}
        {comparison && !loss && <LossStatus failed={failed} onRetry={retry} />}
        {a && b && set && loss && <CompareSummaryMap gameId={gameId} trackId={a.trackId} set={set} lapId={a.id} refId={b.id} loss={loss} edges={edges} mode={mapMode} onModeChange={setMapMode} cursor={cursor} onCursor={moveCursor} />}
      </div>
      {report && <div className="mb-[14px] has-[[data-slot=compare-ai-report]]:mb-8">{report}</div>}
      {comparison && a && b && <div className="grid min-w-0 grid-cols-1 gap-[14px] @5xl/workspace:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <div className="grid min-w-0 content-start gap-[14px]">
          <GapChart comparison={comparison} onCursorMove={moveFromGapChart} />
          {set && loss && <Card title={m.compare_summary_speed()}>
            <LossCharts set={set} lapId={a.id} refId={b.id} loss={loss} corner={null} cursor={cursor} onCursor={moveCursor} gameId={gameId} className="" />
          </Card>}
          {byTime && worst && <div className="grid min-w-0 grid-cols-1 gap-[14px] @5xl/workspace:auto-cols-fr @5xl/workspace:grid-flow-col @5xl/workspace:grid-cols-none">
            <Card title={m.compare_summary_corners()}>
              <CornerList loss={byTime} current={null} onSelect={onOpenTimeLoss} className="font-sans" />
            </Card>
            {worst.lossS > LEVEL_S && <BiggestLoss corner={worst} gameId={gameId} />}
          </div>}
        </div>
        <div className="grid min-w-0 content-start gap-[14px]">
          <CompareLapTotals gameId={gameId} comparison={comparison} replays={replays} />
          <CompareSegmentTable segments={segments} title={m.compare_summary_segments()} />
        </div>
      </div>}
    </div>
  );
}
