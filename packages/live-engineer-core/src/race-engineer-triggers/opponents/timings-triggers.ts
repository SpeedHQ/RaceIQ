import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import type { RaceEngineerTriggerFunction, RaceEngineerTriggerDraftV1, RaceEngineerTriggerInputV1 } from "../contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import type { PreviousValueState } from "../common";
import { disarm } from "../common";
import { outOfPits } from "../status";
import { triggerIncidents, triggerTrafficHazards, type HazardState, type IncidentState } from "./traffic-triggers";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const draft = (eventKey: string, payload: Record<string, RaceEngineerTriggerDraftV1["payload"][string]>, evidenceSemanticIds: TelemetryVariableId[]): RaceEngineerTriggerDraftV1 => ({ eventKey, severity: "info", payload, evidenceSemanticIds });

type GapDirection = "closing" | "growing";
type SideState = { car: string | null; announced: GapDirection | null; announcedAt: number };
type BattleState = { since?: number; dissolvedSince?: number; rearmed: boolean; announcedAt: number };
type TimingState = { observedAt: number; ahead?: SideState; behind?: SideState; battle: BattleState };

const MIN_CLOSING_S_PER_LAP = 0.3;
const MIN_CLOSING_S_PER_S = 0.005;
const MAX_ANNOUNCED_GAP_S = 5;
const FOLLOW_UP_MS = 45_000;
const REVERSAL_MS = 15_000;
const BATTLE_MAX_NEAREST_GAP_S = 3;
const BATTLE_MAX_SPREAD_S = 1;
const BATTLE_DISSOLVED_SPREAD_S = 1.5;
const BATTLE_SUSTAIN_MS = 5_000;
const BATTLE_REARM_MS = 20_000;
const BATTLE_COOLDOWN_MS = 90_000;
const newBattle = (): BattleState => ({ rearmed: true, announcedAt: Number.NEGATIVE_INFINITY });
const IRACING_RACING_STATE = 4;
const IRACING_FLAG_GREEN = 0x4;
const IRACING_FLAGS_NOT_GREEN = 0x8 | 0x10 | 0x100 | 0x200 | 0x4000 | 0x8000;
const GAP_EVIDENCE: Partial<Record<GameId, TelemetryVariableId[]>> = {
  acc: ["timing.gap-ahead-ms", "timing.gap-behind-ms"],
  "ac-evo": ["timing.gap-ahead-ms", "timing.gap-behind-ms"],
  iracing: ["timing.competitor.relative-gap"],
  "f1-2025": ["timing.competitor.gap-to-ahead"],
  lmu: ["timing.gap.car-ahead", "timing.gap.car-behind"],
};

type TimingGate = (input: RaceEngineerTriggerInputV1) => boolean;

const iracingTimingGate: TimingGate = ({ frame }) => {
  const flags = frame.ok("session.session-flags");
  return frame.ok("session.session-state") === IRACING_RACING_STATE && finite(flags) &&
    (flags & IRACING_FLAG_GREEN) !== 0 && (flags & IRACING_FLAGS_NOT_GREEN) === 0 && frame.ok("race.on-pit-road") === false;
};

const TIMING_GATES: Partial<Record<GameId, TimingGate>> = {
  acc: ({ frame, context }) => frame.ok("session.session-state") === 5 && outOfPits(frame.ok("race.pit-status")) && !context.caution,
  "ac-evo": ({ frame, context }) => frame.ok("race.flag-status") !== undefined && outOfPits(frame.ok("race.pit-status")) && !context.caution,
  "f1-2025": ({ frame, context }) =>
    frame.ok("race.safety-car-status") === 0 && frame.ok("race.flag-status") !== undefined &&
    frame.ok("race.pit-status") !== undefined && !context.pit && !context.caution,
  iracing: iracingTimingGate,
  lmu: ({ frame, context }) => frame.ok("race.on-pit-road") === false && !context.caution,
};

const timingGate = (input: RaceEngineerTriggerInputV1): boolean => {
  const { frame, context } = input;
  if (context.spectating || frame.ok("session.session-type") !== "race") return false;
  return TIMING_GATES[context.simulator as GameId]?.(input) ?? false;
};

const battleAhead = (state: BattleState, cars: LiveGapTrendData["carsAhead"], now: number, evidence: TelemetryVariableId[]): RaceEngineerTriggerDraftV1 | null => {
  const first = cars[0];
  const second = cars[1];
  const spread = first && second ? second.gapS - first.gapS : Number.POSITIVE_INFINITY;
  if (spread > BATTLE_DISSOLVED_SPREAD_S) {
    state.dissolvedSince ??= now;
    if (now - state.dissolvedSince >= BATTLE_REARM_MS) state.rearmed = true;
  } else state.dissolvedSince = undefined;
  if (!first || !second || first.gapS > BATTLE_MAX_NEAREST_GAP_S || spread > BATTLE_MAX_SPREAD_S) { state.since = undefined; return null; }
  state.since ??= now;
  if (!state.rearmed || now - state.since < BATTLE_SUSTAIN_MS || now - state.announcedAt < BATTLE_COOLDOWN_MS) return null;
  state.rearmed = false;
  state.announcedAt = now;
  const third = cars[2];
  const carCount = third && third.gapS - second.gapS <= BATTLE_MAX_SPREAD_S ? 3 : 2;
  return { ...draft("battle-ahead", { carCount, gapSeconds: first.gapS }, evidence), subjectId: "battle-ahead" };
};

const triggerRaceGaps: RaceEngineerTriggerFunction<PreviousValueState> = (input, state) => {
  const gapTrend = input.context.gapTrend;
  const now = input.sessionTimeMs;
  if (!gapTrend || !finite(now) || !timingGate(input)) return disarm(state);
  let previous = state.armed ? state.previous as TimingState : undefined;
  if (!previous || now < previous.observedAt) previous = { observedAt: now, battle: newBattle() };
  previous.observedAt = now;
  state.armed = true;
  state.previous = previous;
  const evidence = GAP_EVIDENCE[input.context.simulator] ?? [];
  const events: RaceEngineerTriggerDraftV1[] = [];
  for (const side of ["ahead", "behind"] as const) {
    const neighbour = gapTrend[side];
    if (!neighbour || (neighbour.closingSPerS === null && neighbour.closingSPerLap === null) || neighbour.gapS > MAX_ANNOUNCED_GAP_S) {
      delete previous[side];
      continue;
    }
    let sample = previous[side];
    if (!sample || sample.car !== neighbour.carId) {
      sample = { car: neighbour.carId, announced: null, announcedAt: Number.NEGATIVE_INFINITY };
      previous[side] = sample;
    }
    const perSecond = neighbour.closingSPerS;
    const perLap = neighbour.closingSPerLap;
    const trend: GapDirection | null = perSecond !== null && perSecond >= MIN_CLOSING_S_PER_S ? "closing"
      : perSecond !== null && perSecond <= -MIN_CLOSING_S_PER_S ? "growing"
        : perLap === null ? null : perLap >= MIN_CLOSING_S_PER_LAP ? "closing" : perLap <= -MIN_CLOSING_S_PER_LAP ? "growing" : null;
    if (!trend) continue;
    const elapsed = now - sample.announcedAt;
    let eventKey: string;
    if (sample.announced === null) eventKey = `gap-${side}-${trend}`;
    else if (sample.announced === trend) {
      if (elapsed < FOLLOW_UP_MS) continue;
      eventKey = `gap-${side}-still-${trend}`;
    } else {
      if (elapsed < REVERSAL_MS) continue;
      eventKey = `gap-${side}-reversed-${trend}`;
    }
    sample.announced = trend;
    sample.announcedAt = now;
    const car = neighbour.carId === null ? Number.NaN : Number(neighbour.carId);
    events.push({
      ...draft(eventKey, { competitorIndex: Number.isFinite(car) ? car : null, gapSeconds: neighbour.gapS, closingSPerLap: perLap, closingSPerS: perSecond }, evidence),
      subjectId: `${side}:${neighbour.carId ?? "unknown"}`,
    });
  }
  const battle = battleAhead(previous.battle, gapTrend.carsAhead, now, evidence);
  if (battle) events.push(battle);
  return events.length ? events : null;
};

type TimingsHolder = { gaps: PreviousValueState; hazards: HazardState; incidents: IncidentState };
export const triggerTimings: RaceEngineerTriggerFunction<PreviousValueState> = (input, state) => {
  const holder = state.previous as TimingsHolder | undefined ?? { gaps: { previous: undefined, armed: false }, hazards: { observedAt: Number.NEGATIVE_INFINITY, calls: new Map(), lastSlowCallAt: Number.NEGATIVE_INFINITY }, incidents: { observedAt: Number.NEGATIVE_INFINITY, announced: new Map(), lastKind: new Map(), groupSince: new Map(), lastCallAt: Number.NEGATIVE_INFINITY, lastCrashCallAt: Number.NEGATIVE_INFINITY } };
  state.previous = holder;
  state.armed = true;
  const gaps = triggerRaceGaps(input, holder.gaps);
  const extras = [triggerTrafficHazards(input, holder.hazards), triggerIncidents(input, holder.incidents)].filter(event => event !== null);
  if (!extras.length) return gaps;
  return gaps === null ? extras : "eventKey" in gaps ? [gaps, ...extras] : [...gaps, ...extras];
};

// No watch selection exists in the engineer input/config; never invent watched cars.
