import { type ReactNode, useEffect, useRef, useState } from "react";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { m } from "@raceiq/client-platform/messages";
import { liveMessages } from "./live-messages";
import { placeLabelsBelow, placeTimelineLabels, type RaceLineStop, type TireLimitKind } from "./live-race-line";
import { type LiveStrategyState, useLiveStrategyState } from "./live-strategy-state";
import { limiterText, missingFuelText, serviceText } from "./PitCallCard";
import { AutoPlanState } from "./PitEstimate";
import { useSupportsStrategy } from "./strategy-support";

/** Label sizes are in em, because the text grows with the page. */
const MAX_LABEL_EM = 10;
const FLUSH_LABEL_EM = 16;
const LIMIT_LABEL_EM = 11;
const FLUSH_LIMIT_LABEL_EM = 18;
const LABEL_OFFSET_PX = 18;
/** Average width of a character, which estimates a label without measuring it. */
const FLUSH_CHAR_EM = 0.58;
const NEXT_TITLE_CHAR_EM = 0.75;
const TITLE_CHAR_EM = 0.6;
const DETAIL_CHAR_EM = 0.55;
/** Left of this the label of the current lap would leave the overlay. */
const NOW_LABEL_FLIP_PERCENT = 15;
const LABEL_ROW_EM = 3;
/** A flush timeline writes each label on one line, so that a low overlay keeps large text. */
const FLUSH_ROW_EM = 1.5;
const LIMIT_ROW_EM = 1.35;
const RACE_LINE_PX = 4;
/** Room for the dots on the line when no label is above it. */
const MARK_ROOM_EM = 0.4;
const UNMEASURED = { width: 640, height: 160, em: 14 };

interface StopMark { id: string; position: number; title: string; detail: string | null; kind: "done" | "next" | "later" | "finish" }

function stopMark(stop: RaceLineStop, phase: string, lap: number | null): StopMark {
  const id = `${stop.state}-${stop.lap}`;
  const position = stop.lap + 1;
  if (stop.state === "done") {
    return { id, position, kind: "done", title: m.pit_timeline_lap({ lap: stop.lap }), detail: stop.lostSeconds == null ? null : liveMessages(m).race_plan_live_pit_lost({ seconds: stop.lostSeconds.toFixed(1) }) };
  }
  const current = stop.state === "next" && stop.lap === lap;
  const now = current && phase === "due" ? m.pit_call_this_lap() : current && phase === "pit" ? m.pit_call_in_pit() : null;
  return { id, position, kind: stop.state, title: now ?? m.race_timeline_pit_lap({ lap: stop.lap }), detail: serviceText(stop.service) };
}

function stopMarks({ line, pit }: LiveStrategyState): StopMark[] {
  const { phase } = line.call;
  const marks = line.stops.map((stop) => stopMark(stop, phase, line.lap));
  const lastLap = line.windows.every((shown) => shown.to === line.pitBy);
  if (line.pitBy != null) marks.push({
    id: "pit-by", position: line.pitBy + 1, kind: "next", detail: limiterText(pit?.limitedBy),
    title: phase === "due" ? m.pit_call_this_lap() : lastLap ? m.race_timeline_pit_by({ lap: line.pitBy }) : m.race_timeline_pit_lap({ lap: line.pitBy }),
  });
  if (line.finishLap != null) marks.push({ id: "finish", position: line.finishLap + 1, kind: "finish", title: m.common_finish(), detail: m.pit_timeline_lap({ lap: line.finishLap }) });
  return marks;
}

function fuelLimitText(state: LiveStrategyState): { text: string; short: boolean } | null {
  const limit = state.line.fuelLimit;
  if (!limit) return null;
  if (limit.margin == null || limit.margin >= 0) return { text: m.pit_timeline_lap({ lap: limit.lap }), short: false };
  return { text: m.race_timeline_fuel_short({ lap: limit.lap, laps: Math.abs(limit.margin).toFixed(1) }), short: true };
}

function labelWidth({ title, detail, kind }: StopMark, em: number, flush: boolean): number {
  if (flush) return Math.min(FLUSH_LABEL_EM, (title.length + (detail?.length ?? 0) + 1) * FLUSH_CHAR_EM) * em + LABEL_OFFSET_PX;
  return Math.min(MAX_LABEL_EM, Math.max(title.length * (kind === "next" ? NEXT_TITLE_CHAR_EM : TITLE_CHAR_EM), (detail?.length ?? 0) * DETAIL_CHAR_EM)) * em + LABEL_OFFSET_PX;
}

const MARK_TONE = { done: "text-app-text-dim", next: "text-app-text", later: "text-app-text", finish: "text-app-text-dim" } as const;

function StopLabel({ mark, due, flush, opensLeft }: { mark: StopMark; due: boolean; flush: boolean; opensLeft: boolean }) {
  const next = mark.kind === "next";
  const dueTone = next && due ? "" : "text-app-text";
  const titleTone = mark.kind === "done" ? "text-app-text-muted" : dueTone;
  return <div className={`absolute top-0 w-max leading-tight ${opensLeft ? "right-2.5" : "left-2.5"} ${flush ? "flex gap-[0.4em]" : ""}`} style={{ maxWidth: `${flush ? FLUSH_LABEL_EM : MAX_LABEL_EM}em` }}>
    <p className={`truncate font-semibold ${next && !flush ? "text-[1.25em]" : ""} ${titleTone}`}>{mark.title}</p>
    <p className="truncate tabular-nums text-app-text-secondary">{mark.detail}</p>
  </div>;
}

function MarkAbove({ mark, left, row, due, flush, opensLeft }: { mark: StopMark; left: number; row: 0 | 1 | null; due: boolean; flush: boolean; opensLeft: boolean }) {
  const next = mark.kind === "next";
  const tone = next && due ? "text-status-warning" : MARK_TONE[mark.kind];
  return <div className={`absolute bottom-0 w-px bg-current ${tone}`} style={{ left: `${left}%`, top: row == null ? "calc(100% - 0.75rem)" : `${row * (flush ? FLUSH_ROW_EM : LABEL_ROW_EM)}em` }}>
    <span className="absolute -bottom-2.25 -left-1.5 size-3.5 rounded-full border-2 border-app-card bg-current" />
    {row != null && <StopLabel mark={mark} due={due} flush={flush} opensLeft={opensLeft} />}
  </div>;
}

interface LimitMark { id: string; position: number; tone: string; title: string; detail: string }

const TIRE_LIMIT_TONE: Record<TireLimitKind, string> = { cliff: "text-(--severity-caution)", dead: "text-(--severity-critical)" };

const tireLimitTitle = (kind: TireLimitKind) => kind === "cliff" ? m.pit_cliff() : m.pit_dead();

/** Latest first. Each has its own row, so a mark never runs down through the label of another. */
function limitMarks(state: LiveStrategyState): LimitMark[] {
  const { finishLap, fuelLimit, tireLimits } = state.line;
  const afterFinish = (position: number) => finishLap != null && position >= finishLap + 1;
  const fuel = fuelLimitText(state);
  const marks = tireLimits.map(({ kind, position, lap }): LimitMark => ({
    id: kind, position, title: tireLimitTitle(kind), detail: m.pit_timeline_lap({ lap }),
    tone: afterFinish(position) ? "text-app-text-dim" : TIRE_LIMIT_TONE[kind],
  }));
  if (fuel && fuelLimit && !afterFinish(fuelLimit.position)) marks.push({
    id: "fuel", position: fuelLimit.position, title: m.pit_timeline_fuel_limit(), detail: fuel.text,
    tone: fuel.short ? "text-(--severity-critical)" : "text-(--severity-caution)",
  });
  return marks.reverse().sort((left, right) => right.position - left.position);
}

function LimitMarkBelow({ mark, left, row, flush, opensLeft }: { mark: LimitMark; left: number; row: number; flush: boolean; opensLeft: boolean }) {
  return <div data-testid={`race-timeline-${mark.id}`} className={`absolute top-0 w-px bg-current ${mark.tone}`} style={{ left: `${left}%`, height: `${(row + 1) * LIMIT_ROW_EM}em` }}>
    <span className="absolute -left-1.5 -top-2.25 size-3.5 rounded-full border-2 border-app-card bg-current" />
    <p className={`absolute bottom-0 ${opensLeft ? "right-2.5" : "left-2.5"} flex w-max gap-[0.4em] leading-tight`} style={{ maxWidth: `${flush ? FLUSH_LIMIT_LABEL_EM : LIMIT_LABEL_EM}em` }}>
      <span className="truncate font-semibold text-app-text">{mark.title}</span>
      <span className="shrink-0 tabular-nums">{mark.detail}</span>
    </p>
  </div>;
}

function NowMark({ left, lap, row, flush }: { left: number; lap: number; row: number; flush: boolean }) {
  return <div className={`absolute top-0 w-px bg-current text-app-accent ${flush ? "" : "bottom-0"}`} style={{ left: `${left}%`, height: flush ? `${(row + 1) * LIMIT_ROW_EM}em` : undefined }}>
    <span className="absolute -left-1.5 -top-2.25 size-3.5 rounded-full border-2 border-app-card bg-current" />
    <div className={`absolute w-max leading-tight ${flush && left < NOW_LABEL_FLIP_PERCENT ? "left-2.5" : "right-2.5 text-end"} bottom-0 ${flush ? "flex gap-[0.4em]" : ""}`} style={{ maxWidth: `${MAX_LABEL_EM}em` }}>
      <p className="truncate font-semibold text-app-text">{m.pit_timeline_now()}</p>
      <p className="truncate tabular-nums text-app-text-secondary">{m.pit_timeline_lap({ lap })}</p>
    </div>
  </div>;
}

function useTrackSize() {
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(UNMEASURED);
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    const resize = new ResizeObserver(() => setSize({ width: node.clientWidth || UNMEASURED.width, height: node.clientHeight || UNMEASURED.height, em: Number.parseFloat(getComputedStyle(node.parentElement!).fontSize) || UNMEASURED.em }));
    resize.observe(node);
    return () => resize.disconnect();
  }, []);
  return { root, size };
}

/** Which row each label takes, and how high the part above the line is. */
function placeMarks({ marks, size, share, firstRow, flush }: { marks: readonly StopMark[]; size: typeof UNMEASURED; share: (position: number) => number; firstRow: 0 | 1; flush: boolean }) {
  const next = marks.find((mark) => mark.kind === "next");
  const opensLeft = (mark: StopMark) => flush && share(mark.position) * size.width + labelWidth(mark, size.em, flush) > size.width;
  const rows = placeTimelineLabels(
    marks.map((mark) => {
      const width = labelWidth(mark, size.em, flush);
      const x = share(mark.position) * size.width;
      return { id: mark.id, x: opensLeft(mark) ? x - width : x, width };
    }),
    [...(next ? [next.id] : []), "finish"],
    firstRow,
  );
  const labelRow = (id: string) => rows.get(id) ?? null;
  const aboveEm = Math.max(MARK_ROOM_EM, ...marks.map((mark) => ((labelRow(mark.id) ?? -1) + 1) * FLUSH_ROW_EM));
  return { labelRow, opensLeft, aboveEm };
}

const limitLabelWidth = ({ title, detail }: Pick<LimitMark, "title" | "detail">, em: number): number =>
  Math.min(FLUSH_LIMIT_LABEL_EM, (title.length + detail.length + 1) * FLUSH_CHAR_EM) * em + LABEL_OFFSET_PX;

/** The labels below a flush line share rows where they fit side by side. */
function placeFlushLimits({ limits, now, lap, size, share }: { limits: readonly LimitMark[]; now: number | null; lap: number | null; size: typeof UNMEASURED; share: (position: number) => number }) {
  const labels = limits.map((mark) => {
    const x = share(mark.position) * size.width;
    const width = limitLabelWidth(mark, size.em);
    return { id: mark.id, x, width, opensLeft: x + width > size.width };
  });
  if (now != null && lap != null) labels.push({
    id: "now", x: now / 100 * size.width, opensLeft: now >= NOW_LABEL_FLIP_PERCENT,
    width: limitLabelWidth({ title: m.pit_timeline_now(), detail: m.pit_timeline_lap({ lap }) }, size.em),
  });
  const rows = placeLabelsBelow(labels);
  return { rows, leftward: new Set(labels.filter(({ opensLeft }) => opensLeft).map(({ id }) => id)) };
}

function Track({ state, marks, firstRow, flush }: { state: LiveStrategyState; marks: readonly StopMark[]; firstRow: 0 | 1; flush: boolean }) {
  const { root, size } = useTrackSize();
  const { line } = state;
  const share = (position: number) => Math.max(0, Math.min(1, (position - 1) / (line.end - 1)));
  const { labelRow, opensLeft, aboveEm } = placeMarks({ marks, size, share, firstRow, flush });
  const now = line.position == null ? null : share(line.position) * 100;
  const limits = limitMarks(state);
  const below = flush ? placeFlushLimits({ limits, now, lap: line.lap, size, share }) : null;
  const neededEm = aboveEm + RACE_LINE_PX / size.em + (Math.max(-1, ...(below?.rows.values() ?? [])) + 1) * LIMIT_ROW_EM;
  const fontScale = Math.min(1, size.height / size.em / neededEm);
  return <div ref={root} aria-hidden="true" className={`hidden h-full @min-[768px]/workspace:grid ${flush ? "mx-2" : "ml-[4.5em] mr-[10em] min-h-32 grid-rows-[minmax(5.5em,58fr)_0.25rem_minmax(4.2em,42fr)]"}`} style={flush ? { fontSize: `${fontScale}em`, gridTemplateRows: `${aboveEm}em 0.25rem minmax(0, 1fr)` } : undefined}>
    <div className="relative">
      {marks.map((mark) => <MarkAbove key={mark.id} mark={mark} left={share(mark.position) * 100} row={labelRow(mark.id)} due={line.call.phase === "due"} flush={flush} opensLeft={opensLeft(mark)} />)}
    </div>
    <div className="relative rounded-full bg-app-selected">
      {now != null && <span className="absolute inset-y-0 left-0 rounded-full bg-app-text-dim" style={{ width: `${now}%` }} />}
      {line.windows.map((shown) => <span key={shown.from} data-testid="race-timeline-window" className="absolute -inset-y-1 rounded-xs bg-status-info/55" style={{ left: `${share(shown.from) * 100}%`, right: `${100 - share(shown.to + 1) * 100}%` }} />)}
    </div>
    <div className="relative">
      {limits.map((mark, row) => <LimitMarkBelow key={mark.id} mark={mark} left={share(mark.position) * 100} row={below?.rows.get(mark.id) ?? row} flush={flush} opensLeft={below?.leftward.has(mark.id) ?? false} />)}
      {now != null && line.lap != null && <NowMark left={now} lap={line.lap} row={below?.rows.get("now") ?? 0} flush={flush} />}
    </div>
  </div>;
}

function Row({ term, children, className = "", kind }: { term: string; children: ReactNode; className?: string; kind?: string }) {
  return <div data-kind={kind} className={`flex min-w-0 items-baseline justify-between gap-3 ${className}`}>
    <dt className="shrink-0 text-app-text-secondary">{term}</dt>
    <dd className="min-w-0 truncate text-end font-semibold tabular-nums">{children}</dd>
  </div>;
}

/** The race from start to finish: a line on wide pages, a list on phones and for screen readers. */
export function RaceTimelineCard({ view, pit, flush = false }: { view: LiveTelemetryView; pit: LivePitData | null; flush?: boolean }) {
  const state = useLiveStrategyState({ view, pit });
  const supportsStrategy = useSupportsStrategy();
  if (!state) return null;
  const { activePlan, line } = state;
  const showsPlanState = !flush && supportsStrategy && line.call.phase !== "practice" && (!activePlan || activePlan.origin === "auto");
  const marks = stopMarks(state);
  const fuel = fuelLimitText(state);
  const missingFuel = missingFuelText(state);
  return (
    <section data-testid="race-timeline" data-plan={activePlan?.id} aria-label={m.race_timeline_title()} className={`relative flex h-full min-w-0 flex-col gap-3 text-app-text ${flush ? "px-3 pt-0 pb-1 text-[length:min(25cqh,2.6cqw)]" : "min-h-40 rounded-app-card bg-app-card p-5"}`}>
      {showsPlanState && <div className="flex min-w-0 items-center gap-1.5 @min-[768px]/workspace:absolute @min-[768px]/workspace:left-5 @min-[768px]/workspace:right-40 @min-[768px]/workspace:top-4">
        {!activePlan && <p className="shrink-0 text-app-text-secondary">{state.planMismatch ? m.race_plan_mismatch() : m.race_plan_none_loaded()}</p>}
        <AutoPlanState state={state} />
      </div>}
      <Track state={state} marks={marks} firstRow={showsPlanState ? 1 : 0} flush={flush} />
      <dl className="grid min-w-0 gap-2 @min-[768px]/workspace:sr-only">
        {line.lap != null && <Row kind="now" term={m.pit_timeline_now()}>{m.pit_timeline_lap({ lap: line.lap })}</Row>}
        {line.windows.map((shown) => <Row key={shown.from} kind="window" term={m.label_pit_window()}>{m.race_timeline_laps({ first: shown.from, last: shown.to })}</Row>)}
        {marks.map((mark) => <Row key={mark.id} kind={mark.kind} term={mark.title}>{mark.detail}</Row>)}
        {line.tireLimits.map(({ kind, lap }) => <Row key={kind} kind={`tire-${kind}`} term={tireLimitTitle(kind)}>{m.pit_timeline_lap({ lap })}</Row>)}
        {(fuel || missingFuel) && <Row kind="fuel" term={m.pit_timeline_fuel_limit()} className={fuel?.short ? "text-(--severity-critical)" : ""}>{fuel?.text ?? missingFuel}</Row>}
      </dl>
    </section>
  );
}
