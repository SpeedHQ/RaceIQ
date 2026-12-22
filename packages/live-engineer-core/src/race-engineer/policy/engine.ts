import type { GameId } from "@raceiq/shared/games/ids";
import { RACE_ENGINEER_AUTOMATIC_EVENTS } from "@raceiq/shared/telemetry/live/race-engineer-callout-contract";
import type { RaceEventBatchV1, RaceEventV1 } from "../../race-events/contracts";
import type { RaceEventKey } from "../../race-events/types";
import { GAME_PRIORITY_OVERRIDES, defaultRules } from "./rules";
import type { CalloutPriority, CalloutRule, PolicyDecision, PolicyShared, PolicySpotterCallout, PolicySubmission, SpotterTiming } from "./types";

const FAMILY_ORDER: readonly string[] = [...RACE_ENGINEER_AUTOMATIC_EVENTS, "Spotter"];
const LAST_ORDER = FAMILY_ORDER.length;

const pushTo = (routed: Map<RaceEventKey, RaceEventV1[]>, key: RaceEventKey, event: RaceEventV1): void => {
  const list = routed.get(key);
  if (list) list.push(event);
  else routed.set(key, [event]);
};
const familyOrder = (family: string): number => FAMILY_ORDER.indexOf(family);

const resolvePriority = (rule: CalloutRule, event: RaceEventV1): CalloutPriority =>
  typeof rule.priority === "function" ? rule.priority(event) : rule.priority;

interface Entry { readonly order: number; readonly submission: PolicySubmission }

const noCarsPassed = (): number => 0;

const createShared = (): PolicyShared => ({
  spotterQuietUntilMs: 0, riskWarnedAtMs: new Map(),
  slowCarCalledAtMs: Number.NEGATIVE_INFINITY, whiteFlagCalledAtMs: Number.NEGATIVE_INFINITY,
  stoppedCarsCalled: { atMs: Number.NEGATIVE_INFINITY, many: false },
});

export class RaceEnginePolicy {
  readonly rules: Readonly<Record<RaceEventKey, CalloutRule>>;
  private readonly filterKeys: readonly RaceEventKey[];
  private readonly states = new Map<RaceEventKey, unknown>();
  private shared: PolicyShared = createShared();

  constructor(game: GameId, spotterTiming: Partial<SpotterTiming> = {}) {
    const rules = defaultRules();
    rules["spotter-overlap"] = { ...rules["spotter-overlap"], spotter: { ...rules["spotter-overlap"].spotter!, ...spotterTiming } };
    for (const [eventKey, priority] of Object.entries(GAME_PRIORITY_OVERRIDES[game] ?? {}) as [RaceEventKey, CalloutPriority][]) {
      rules[eventKey] = { ...rules[eventKey], priority };
    }
    this.rules = rules;
    const filtered = (Object.keys(rules) as RaceEventKey[]).filter((key) => rules[key].filter);
    const rank = (key: RaceEventKey): number => {
      const filter = rules[key].filter!;
      return filter.placement === "last" ? LAST_ORDER : familyOrder(filter.family);
    };
    this.filterKeys = filtered.map((key, index) => ({ key, index })).sort((a, b) => rank(a.key) - rank(b.key) || a.index - b.index).map(({ key }) => key);
  }

  reset(): void {
    this.states.clear();
    this.shared = createShared();
  }

  settledPositionGain(batch: RaceEventBatchV1, carsCloseAhead: (radiusM: number) => number, takeCarsPassed: () => number = noCarsPassed): readonly PolicySubmission[] {
    const key: RaceEventKey = "position-changed";
    const rule = this.rules[key];
    const filter = rule.filter!;
    if (!rule.speak) return [];
    if (!this.states.has(key)) this.states.set(key, filter.createState());
    return filter.step({ rule, events: [], batch, nowMs: batch.sessionTimeMs, shared: this.shared, carsCloseAhead, takeCarsPassed }, this.states.get(key))
      .flatMap((emission) => "event" in emission ? [{ event: emission.event, rule, priority: emission.priority ?? resolvePriority(rule, emission.event) }] : []);
  }

  private routeEvents(batch: RaceEventBatchV1, entries: Entry[], noRule: RaceEventV1[]): Map<RaceEventKey, RaceEventV1[]> {
    const routed = new Map<RaceEventKey, RaceEventV1[]>();
    for (const event of batch.events) {
      const key = event.eventKey as RaceEventKey;
      const rule = this.rules[key];
      if (!rule) {
        noRule.push(event);
        continue;
      }
      if (rule.filter) pushTo(routed, key, event);
      else if (rule.speak) entries.push({ order: familyOrder(event.family), submission: { event, rule, priority: resolvePriority(rule, event) } });
    }
    return routed;
  }

  private stepFilter(
    key: RaceEventKey,
    events: readonly RaceEventV1[],
    batch: RaceEventBatchV1,
    carsCloseAhead: (radiusM: number) => number,
    takeCarsPassed: () => number,
    entries: Entry[],
    spotter: PolicySpotterCallout[],
  ): void {
    const rule = this.rules[key];
    const filter = rule.filter!;
    if (batch.lifecycle?.stale.includes(filter.family)) return;
    if (batch.lifecycle?.rearmed.includes(filter.family)) this.states.delete(key);
    if (!this.states.has(key)) this.states.set(key, filter.createState());
    const emissions = filter.step({ rule, events, batch, nowMs: batch.sessionTimeMs, shared: this.shared, carsCloseAhead, takeCarsPassed }, this.states.get(key));
    if (!rule.speak) return;
    for (const emission of emissions) {
      if ("spotter" in emission) {
        spotter.push({ event: emission.spotter, priority: typeof rule.priority === "function" ? "high" : rule.priority, expiresMs: rule.expiresMs });
        continue;
      }
      const order = filter.placement === "last" ? LAST_ORDER : familyOrder(filter.family);
      entries.push({ order, submission: { event: emission.event, rule, priority: emission.priority ?? resolvePriority(rule, emission.event) } });
    }
  }

  evaluate(batch: RaceEventBatchV1, carsCloseAhead: (radiusM: number) => number, takeCarsPassed: () => number = noCarsPassed): PolicyDecision {
    const entries: Entry[] = [];
    const noRule: RaceEventV1[] = [];
    const routed = this.routeEvents(batch, entries, noRule);
    const spotter: PolicySpotterCallout[] = [];
    for (const key of this.filterKeys) this.stepFilter(key, routed.get(key) ?? [], batch, carsCloseAhead, takeCarsPassed, entries, spotter);
    entries.sort((a, b) => a.order - b.order);
    return { submissions: entries.map((entry) => entry.submission), spotter, noRule };
  }
}

export const policyFor = (game: GameId, spotterTiming?: Partial<SpotterTiming>): RaceEnginePolicy => new RaceEnginePolicy(game, spotterTiming);
