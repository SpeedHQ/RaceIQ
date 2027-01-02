import { getGame } from "@raceiq/shared/games/registry";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { m } from "@raceiq/client-platform/messages";
import { DotFlag } from "@raceiq/client-ui/dot-flag";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { liveMessages } from "./live-messages";
import type { PitCall, StopService } from "./live-race-line";
import { type LiveStrategyState, strategyFuelUnit, useLiveStrategyState } from "./live-strategy-state";
import { windowText } from "./StrategyAdherence";
import { fuelValueText } from "./strategy-format";

interface CallText {
  caption: string;
  value?: { figure: string; unit: string };
  words?: string;
  /** There is no number yet: a dash keeps its place and the line says why. */
  missing?: boolean;
  /** The car reaches the finish without another stop. */
  toFinish?: boolean;
  line: string | null;
  note: string | null;
  short?: boolean;
}

/** Why there is no fuel figure; null while the game sends fuel and the rate is known. */
export function missingFuelText({ fuel, gameId, pit }: LiveStrategyState): string | null {
  if (fuel.raw == null) return m.compare_map_not_sent({ game: getGame(gameId).shortName });
  if (!fuel.available) return m.strategy_unavailable();
  return pit?.fuelLapsRemaining == null ? m.strategy_gathering() : null;
}

export function limiterText(limitedBy: "fuel" | "tires" | null | undefined): string | null {
  if (limitedBy === "fuel") return m.strategy_limited_fuel();
  return limitedBy === "tires" ? m.strategy_limited_tires() : null;
}

function tireServiceText(changeTires: boolean | null): string | null {
  if (changeTires == null) return null;
  return changeTires ? m.pit_call_change_tires() : m.pit_call_keep_tires();
}

/** What the crew does at a stop, in one line. */
export function serviceText({ fuel, changeTires }: StopService): string | null {
  if (!fuel) return tireServiceText(changeTires);
  const amount = fuelValueText(fuel.amount, fuel.unit, m);
  return changeTires ? m.race_timeline_fuel_and_tires({ fuel: amount }) : amount;
}

function lapFigure(laps: number, digits: 0 | 1 = 0): CallText["value"] {
  return { figure: laps.toFixed(digits), unit: digits === 0 && laps === 1 ? m.pit_call_unit_lap() : m.pitwindow_laps() };
}

function planNote(state: LiveStrategyState): string | null {
  const lm = liveMessages(m);
  const execution = state.activePlan ? state.snapshot?.execution : null;
  if (execution && !execution.activeFeasible) return lm.race_plan_live_infeasible();
  if (execution?.boxSuggestion) return lm.race_plan_live_box_suggestion({ lap: execution.boxSuggestion.lap, gain: execution.boxSuggestion.gainSeconds.toFixed(1) });
  const missing = missingFuelText(state);
  return missing && `${m.label_fuel()}: ${missing}`;
}

function shortText(state: LiveStrategyState): string | null {
  const limit = state.line.fuelLimit;
  return limit?.margin != null && limit.margin < 0 ? m.pit_call_fuel_short({ lap: limit.lap, laps: Math.abs(limit.margin).toFixed(1) }) : null;
}

/** The fuel does not reach the stop or the finish: how far it lasts comes before anything else. */
function shortCall(state: LiveStrategyState, line: string, note: string | null): CallText {
  return { caption: m.pit_call_fuel_for(), value: lapFigure(state.line.fuelLimit?.laps ?? 0, 1), line, note, short: true };
}

function stopCall(call: Extract<PitCall, { stopLap: number }>, state: LiveStrategyState): CallText {
  const planned = state.model ? windowText(state.model.window, m) : liveMessages(m).race_plan_live_next_stop({ lap: call.stopLap });
  const short = shortText(state);
  if (call.phase === "due") {
    const reason = state.activePlan ? planned : limiterText(state.pit?.limitedBy);
    return { caption: m.pit_timeline_lap({ lap: call.stopLap }), words: m.pit_call_this_lap(), line: short ?? reason, note: short ? reason : planNote(state) };
  }
  if (short) return shortCall(state, short, planned);
  return { caption: m.pitwindow_in(), value: lapFigure(call.laps), line: planned, note: planNote(state) };
}

function lastStintCall(laps: number | null, state: LiveStrategyState): CallText {
  const lm = liveMessages(m);
  const noStop = state.activePlan ? lm.race_plan_live_no_more_stops() : lm.race_finish_no_stop();
  const short = shortText(state);
  if (short) return shortCall(state, short, noStop);
  const margin = state.line.fuelLimit?.margin;
  const note = margin == null ? planNote(state) : m.pit_call_fuel_spare({ laps: margin.toFixed(1) });
  if (laps == null) return { caption: m.race_status(), toFinish: true, line: noStop, note };
  return { caption: m.pit_call_laps_to_go(), value: lapFigure(laps), toFinish: true, line: noStop, note };
}

function visitCall({ fuel, changeTires }: StopService): CallText {
  const line = tireServiceText(changeTires);
  if (!fuel) return { caption: m.label_pit_window(), words: m.pit_call_in_pit(), line, note: null };
  const [figure = "", unit = ""] = fuelValueText(fuel.amount, fuel.unit, m).split(/(?<=\d)\s*(?=\D+$)/);
  return { caption: m.pit_call_fuel_to_add(), value: { figure, unit }, line, note: null };
}

function estimateCall({ laps, limitedBy, window }: Extract<PitCall, { phase: "estimate" }>, { pit, fuel, line }: LiveStrategyState): CallText {
  const toAdd = pit?.fuelToAdd;
  const limiter = limiterText(limitedBy);
  const fuelNote = toAdd ? liveMessages(m).race_finish_fuel_to_add({ value: fuelValueText(toAdd, strategyFuelUnit(fuel), m) }) : null;
  const caption = m.pitwindow_in();
  const value = lapFigure(laps, 1);
  if (!window) return { caption, value, line: limiter, note: fuelNote };
  const open = line.lap != null && line.lap >= window.from;
  return {
    caption, value, note: [limiter, fuelNote].filter((text) => text != null).join(" · ") || null,
    line: open ? liveMessages(m).race_adherence_window_open({ last: window.to }) : liveMessages(m).race_adherence_window_upcoming({ first: window.from, last: window.to }),
  };
}

function callText(state: LiveStrategyState): CallText {
  const { call } = state.line;
  const noFigure: CallText = { caption: m.label_fuel(), missing: true, line: missingFuelText(state) ?? m.strategy_gathering(), note: null };
  switch (call.phase) {
    case "unknown": return noFigure;
    case "practice": return call.laps == null
      ? noFigure
      : { caption: m.pit_call_fuel_for(), value: lapFigure(call.laps, 1), line: null, note: null };
    case "pit": return visitCall(call.service);
    case "estimate": return estimateCall(call, state);
    case "last": return lastStintCall(call.laps, state);
    default: return stopCall(call, state);
  }
}

function cardSurface(due: boolean, flush: boolean): string {
  const color = flush ? "text-app-text" : "bg-app-card text-app-text";
  return `${flush ? "px-4 py-2 text-xl" : "min-h-40 rounded-app-card p-5"} ${due ? "bg-status-warning text-app-on-filled" : color}`;
}

/** What to do about the next stop now. The card and its lines keep their size in every state. */
export function PitCallCard({ view, pit, flush = false }: { view: LiveTelemetryView; pit: LivePitData | null; flush?: boolean }) {
  const state = useLiveStrategyState({ view, pit });
  if (!state) return null;
  const { phase } = state.line.call;
  const due = phase === "due";
  const { caption, value, words, missing, toFinish, line, note, short } = callText(state);
  const quiet = due ? "" : "text-app-text-secondary";
  return (
    <section data-testid="pit-call" data-phase={phase} data-short={short} aria-label={m.label_pit_window()}
      className={`h-full min-w-0 transition-colors motion-reduce:transition-none ${cardSurface(due, flush)}`}>
      <div className="flex h-full min-h-30 flex-col justify-center gap-1 leading-[1.4] [container-type:size]">
        <p className={`h-[1.4em] shrink-0 truncate ${quiet}`}>{caption}</p>
        <div className="flex h-[42cqh] shrink-0 items-center gap-[1em] overflow-hidden">
          {toFinish && <DotFlag className="text-[length:min(40cqh,20cqw)]" />}
          {value && <p className={`flex items-baseline gap-[0.4em] leading-none ${short ? "text-(--severity-critical)" : ""}`}>
            <span className="inline-flex justify-end text-[length:min(40cqh,22cqw)]" style={{ minWidth: value.figure.includes(".") ? "2.86em" : "1.58em" }}><DotNumber value={value.figure} /></span>
            <span className={`text-[1.15em] ${short ? "" : quiet}`}>{value.unit}</span>
          </p>}
          {words && <p className="line-clamp-2 text-[length:min(40cqh,13cqw)] font-bold leading-none tracking-tight">{words}</p>}
          {missing && <p className="text-[length:min(30cqh,16cqw)] leading-none"><DotNumber value="—" /></p>}
        </div>
        <p className={`h-[1.4em] shrink-0 truncate ${missing ? quiet : "font-semibold"} ${short ? "text-(--severity-critical)" : ""}`} title={line ?? undefined}>{line}</p>
        <div className="relative h-0 shrink-0"><p className={`absolute inset-x-0 top-0 truncate text-[0.9em] ${quiet}`} title={note ?? undefined}>{note}</p></div>
      </div>
    </section>
  );
}
