import { describe, expect, test } from "bun:test";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import { riskLevelFor } from "@raceiq/shared/telemetry/live/gap-trend";
import type { LiveGapTrendData, LiveGapTrendNeighbour, LiveRiskyCar, LiveTrackIncident, LiveTrafficHazard } from "@raceiq/shared/telemetry/live/gap-trend";
import type { LiveRadarData, RadarSideCount } from "@raceiq/shared/telemetry/live/radar";
import { LiveEngineerVoiceEngine } from "../../../src/live-engineer-voice-engine";
import { RACE_EVENT_DETECTORS, gameRequirements } from "../../../src/race-events/detector";
import { raceEventSource, type RaceEventContextV1 } from "../../../src/race-events/contracts";
import { CALLOUTS, CALLOUT_AREAS, allNotBuilt, frameHandlerOf, type AnyHandler, type CalloutEventId, type Cell } from "../../../src/race-events/types";
import { acEvoOpponents } from "../../../src/race-events/games/ac-evo/opponents";
import { accOpponents } from "../../../src/race-events/games/acc/opponents";
import { ams2Opponents } from "../../../src/race-events/games/ams2/opponents";
import { f12025Opponents } from "../../../src/race-events/games/f1-2025/opponents";
import { fm2023Opponents } from "../../../src/race-events/games/fm-2023/opponents";
import { gt7Opponents } from "../../../src/race-events/games/gt7/opponents";
import { iracingOpponents } from "../../../src/race-events/games/iracing/opponents";
import { lmuOpponents } from "../../../src/race-events/games/lmu/opponents";
import { SINGLE_BATCH_SILENT_VARIANTS, runHandlerSteps, type EmittedDraft, type HandlerStep } from "../../support/race-events/handler-harness";

type Values = Record<string, unknown>;
type StepContext = NonNullable<HandlerStep["context"]>;
type FrameHandler = Extract<AnyHandler, { kind: "frame" }>;
interface Scenario { name: string; steps: HandlerStep[]; emits: string[][]; drafts?: EmittedDraft[][] }

type AnyCell = Cell<GameId, CalloutEventId>;
const raceroomUnsupported = allNotBuilt("no-game-branch", "RaceRoom has no verified opponent telemetry.");
const cellsOf = (area: unknown): Record<string, AnyCell> => area as Record<string, AnyCell>;
const AREAS: Record<GameId, Record<string, AnyCell>> = {
  "fm-2023": cellsOf(fm2023Opponents), "f1-2025": cellsOf(f12025Opponents), acc: cellsOf(accOpponents), "ac-evo": cellsOf(acEvoOpponents),
  iracing: cellsOf(iracingOpponents), lmu: cellsOf(lmuOpponents), ams2: cellsOf(ams2Opponents), gt7: cellsOf(gt7Opponents),
  raceroom: Object.fromEntries(CALLOUT_AREAS.opponents.map((event) => [event, raceroomUnsupported[event]])),
};
const CELLS = KNOWN_GAME_IDS.flatMap((game) =>
  Object.entries(AREAS[game]).map(([event, cell]) => ({ game, event: event as CalloutEventId, cell })));

const GAP_GAMES: readonly GameId[] = ["acc", "ac-evo", "f1-2025", "iracing", "lmu"];
const GAP_EVIDENCE: Record<string, readonly string[]> = {
  acc: ["timing.gap-ahead-ms", "timing.gap-behind-ms"],
  "ac-evo": ["timing.gap-ahead-ms", "timing.gap-behind-ms"],
  iracing: ["timing.competitor.relative-gap"],
  "f1-2025": ["timing.competitor.gap-to-ahead"],
  lmu: ["timing.gap.car-ahead", "timing.gap.car-behind"],
  "fm-2023": ["race.race-position"],
};
const HAZARD_EVIDENCE = ["motion.speed", "motion.competitor.position-x", "motion.competitor.position-z"];
const INCIDENT_EVIDENCE = ["motion.competitor.position-x", "motion.competitor.position-z"];
const MULTICLASS_EVIDENCE = [
  "identity.player-car-class-id", "motion.position-x", "motion.position-z", "race.competitor.car-index", "race.competitor.connected",
  "race.competitor.pit-status", "race.competitor.car-class-id", "motion.competitor.position-x", "motion.competitor.position-z",
];
const PLAYER_ROW_MULTICLASS_EVIDENCE = [
  "identity.player-car-index", "motion.position-x", "motion.position-z", "race.competitor.car-index",
  "race.competitor.in-pits", "race.competitor.car-class-id", "motion.competitor.position-x", "motion.competitor.position-z", "motion.yaw",
];
const LAP_DISTANCE_MULTICLASS_EVIDENCE = [
  "identity.player-car-index", "timing.lap-fraction", "timing.track-length", "race.competitor.car-index", "race.competitor.car-class-id",
  "race.competitor.pit-status", "race.competitor.track-location", "timing.competitor.best-lap-time", "timing.competitor.lap-fraction",
];
const anonymousNeighbourGames: readonly GameId[] = ["ac-evo", "lmu"];

const RACE_BASE: Values = {
  "session.session-type": "race", "session.session-state": 5, "race.pit-status": "out", "race.on-pit-road": false,
  "race.flag-status": "green", "race.safety-car-status": 0, "session.session-flags": 0x4, "motion.speed": 50, "timing.lap-fraction": 0, "race.race-position": 5,
};
const patch = (base: Values, over: Values): Values => {
  const merged: Values = { ...base, ...over };
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
  return merged;
};
const raceValues = (game: GameId, over: Values = {}): Values =>
  patch({ ...RACE_BASE, "session.session-state": game === "iracing" ? 4 : 5 }, over);

const context = (gapTrend?: LiveGapTrendData | null, over: StepContext = {}): StepContext =>
  ({ sessionActive: true, formation: false, caution: false, pit: false, spectating: false, ...(gapTrend === undefined ? {} : { gapTrend }), ...over });

const neighbour = (carId: string | null, gapS: number, closingSPerLap: number | null, closingSPerS: number | null): LiveGapTrendNeighbour =>
  ({ carId, gapS, direction: closingSPerS === null && closingSPerLap === null ? null : "closing", closingSPerLap, closingSPerS, pace: null });
const trend = (parts: Partial<LiveGapTrendData> = {}): LiveGapTrendData =>
  ({ version: 1, state: "live", ahead: null, behind: null, carsAhead: [], trafficAhead: [], carsCloseAhead: 0, incidents: [], riskyCars: [], riskTracked: false, playerPace: null, fastestLap: null, ...parts });
const hazard = (carId: string | null, distanceM: number, kind: LiveTrafficHazard["kind"]): LiveTrafficHazard =>
  ({ carId, distanceM, speedMps: kind === "stopped" ? 0 : 10, kind, side: null, blocking: null, coverage: null, clearSide: null });
const crash = (id: string, startedAtMs: number): LiveTrackIncident =>
  ({ id, kind: "crash", carCount: 1, cornerLabel: "turn 10", afterCorner: false, lapFraction: 0.5, distanceM: 100, startedAtMs, onTrack: null, side: null, coverage: null, clearSide: null });
const pileup = (id: string, startedAtMs: number): LiveTrackIncident =>
  ({ id, kind: "pileup", carCount: 3, cornerLabel: "turn 10", afterCorner: false, lapFraction: 0.5, distanceM: 100, startedAtMs, onTrack: null, side: null, coverage: null, clearSide: null });

const gapStep = (game: GameId, ms: number, gapTrend: LiveGapTrendData | null, values: Values = {}, over: StepContext = {}): HandlerStep =>
  ({ values: raceValues(game, values), sessionTimeMs: ms, context: context(gapTrend, over) });

type Side = "ahead" | "behind";
type Dir = "closing" | "growing";
const rate = (dir: Dir) => dir === "closing" ? { perLap: 0.5, perS: 0.15 } : { perLap: -0.5, perS: -0.15 };
const sideId = (game: GameId, side: Side): string | null => anonymousNeighbourGames.includes(game) ? null : side === "ahead" ? "6" : "9";
const sideTrend = (game: GameId, side: Side, dir: Dir, gap = 2): LiveGapTrendData =>
  trend({ [side]: neighbour(sideId(game, side), gap, rate(dir).perLap, rate(dir).perS) });
const other = (dir: Dir): Dir => dir === "closing" ? "growing" : "closing";
const gapDraft = (game: GameId, side: Side, dir: Dir, variant: string, gap = 2): EmittedDraft => {
  const id = sideId(game, side);
  return {
    variant, subjectId: `${side}:${id ?? "unknown"}`, evidenceSemanticIds: GAP_EVIDENCE[game]!,
    payload: { competitorIndex: id === null ? null : Number(id), gapSeconds: gap, closingSPerLap: rate(dir).perLap, closingSPerS: rate(dir).perS, riskReason: null, riskLevel: null },
  };
};

type Closer = { name: string; values?: Values; context?: StepContext };
const TIMING_COMMON: Closer[] = [
  { name: "the player is spectating", context: { spectating: true } },
];
const TIMING_UNKNOWN_SESSION: Closer = { name: "session type is unknown", values: { "session.session-type": undefined } };
const TIMING_NOT_RACE: Closer = { name: "the session is not a race", values: { "session.session-type": "qualifying" } };
const timingClosers = (game: GameId): Closer[] => [
  ...TIMING_COMMON,
  ...(game === "ac-evo" || game === "fm-2023" ? [] : [TIMING_UNKNOWN_SESSION, TIMING_NOT_RACE]),
  ...TIMING_CLOSERS[game]!,
];
const TIMING_CLOSERS: Record<string, Closer[]> = {
  "fm-2023": [
    { name: "race position is missing", values: { "race.race-position": undefined } },
    { name: "the player is in the pits", context: { pit: true } },
  ],
  acc: [
    { name: "session state is not 5", values: { "session.session-state": 4 } },
    { name: "pit status is in_pit", values: { "race.pit-status": "in_pit" } },
    { name: "caution is active", context: { caution: true } },
  ],
  "ac-evo": [
    { name: "flag status is missing", values: { "race.flag-status": undefined } },
    { name: "pit status is in_pit", values: { "race.pit-status": "in_pit" } },
    { name: "caution is active", context: { caution: true } },
  ],
  "f1-2025": [
    { name: "safety car status is 1", values: { "race.safety-car-status": 1 } },
    { name: "flag status is missing", values: { "race.flag-status": undefined } },
    { name: "pit status is missing", values: { "race.pit-status": undefined } },
    { name: "the player is in the pits", context: { pit: true } },
    { name: "caution is active", context: { caution: true } },
  ],
  iracing: [
    { name: "session state is not 4", values: { "session.session-state": 5 } },
    { name: "a red flag bit (0x10) is set", values: { "session.session-flags": 0x4 | 0x10 } },
    { name: "a caution bit (0x4000) is set", values: { "session.session-flags": 0x4 | 0x4000 } },
    { name: "session flags are missing", values: { "session.session-flags": undefined } },
    { name: "on pit road", values: { "race.on-pit-road": true } },
  ],
  lmu: [
    { name: "on pit road", values: { "race.on-pit-road": true } },
    { name: "pit road state is missing", values: { "race.on-pit-road": undefined } },
    { name: "caution is active", context: { caution: true } },
  ],
};
const TRAFFIC_COMMON: Closer[] = [
  { name: "the player is spectating", context: { spectating: true } },
  { name: "the player is in the pits", context: { pit: true } },
];
const TRAFFIC_CLOSERS: Record<string, Closer[]> = {
  acc: [{ name: "pit status is in_pit", values: { "race.pit-status": "in_pit" } }, { name: "pit status is missing", values: { "race.pit-status": undefined } }],
  "ac-evo": [{ name: "flag status is missing", values: { "race.flag-status": undefined } }, { name: "pit status is in_pit", values: { "race.pit-status": "in_pit" } }],
  "f1-2025": [{ name: "safety car status is missing", values: { "race.safety-car-status": undefined } }, { name: "pit status is missing", values: { "race.pit-status": undefined } }],
  iracing: [{ name: "on pit road", values: { "race.on-pit-road": true } }, { name: "pit road state is missing", values: { "race.on-pit-road": undefined } }],
  lmu: [{ name: "on pit road", values: { "race.on-pit-road": true } }, { name: "pit road state is missing", values: { "race.on-pit-road": undefined } }],
};

const silentGap = (name: string, game: GameId, gapTrend: LiveGapTrendData | null, closer: Partial<Closer> = {}): Scenario =>
  ({ name, steps: [gapStep(game, 1_000, gapTrend, closer.values, closer.context)], emits: [[]] });

const gapTrendScenarios = (game: GameId): Scenario[] => {
  const scenarios: Scenario[] = [];
  for (const side of ["ahead", "behind"] as const) {
    for (const dir of ["closing", "growing"] as const) {
      const first = `gap-${side}-${dir}`;
      scenarios.push({
        name: `${first}: first call at a 2 s gap`, steps: [gapStep(game, 1_000, sideTrend(game, side, dir))], emits: [[first]],
        drafts: [[gapDraft(game, side, dir, first)]],
      });
      const progressed = dir === "closing" ? 2.25 : 2.75;
      const stillGap = side === "behind" ? Math.min(progressed, 5) : progressed;
      scenarios.push({
        name: `gap-${side}-still-${dir}: repeats after 45 s, silent at 44.999 s`,
        steps: [gapStep(game, 1_000, sideTrend(game, side, dir, 2.5)), gapStep(game, 45_999, sideTrend(game, side, dir, stillGap)), gapStep(game, 46_000, sideTrend(game, side, dir, stillGap))],
        emits: [[first], [], [`gap-${side}-still-${dir}`]],
        drafts: [[gapDraft(game, side, dir, first, 2.5)], [], [gapDraft(game, side, dir, `gap-${side}-still-${dir}`, stillGap)]],
      });
      scenarios.push({
        name: `gap-${side}-reversed-${other(dir)}: fires after 15 s of the opposite trend`,
        steps: [gapStep(game, 1_000, sideTrend(game, side, dir)), gapStep(game, 15_999, sideTrend(game, side, other(dir))), gapStep(game, 16_000, sideTrend(game, side, other(dir)))],
        emits: [[first], [], [`gap-${side}-reversed-${other(dir)}`]],
        drafts: [[gapDraft(game, side, dir, first)], [], [gapDraft(game, side, other(dir), `gap-${side}-reversed-${other(dir)}`)]],
      });
    }
  }
  const id = sideId(game, "ahead");
  scenarios.push({
    name: "both sides announce in one call, ahead first",
    steps: [gapStep(game, 1_000, trend({ ahead: neighbour(id, 2, 0.5, 0.15), behind: neighbour(sideId(game, "behind"), 1.5, -0.5, -0.15) }))],
    emits: [["gap-ahead-closing", "gap-behind-growing"]],
  });
  scenarios.push(silentGap("silent just under 0.02 s/s", game, trend({ ahead: neighbour(id, 2, null, 0.0199) })));
  scenarios.push(silentGap("silent under 0.3 s per lap", game, trend({ ahead: neighbour(id, 2, 0.29, null) })));
  scenarios.push(silentGap("silent at a 600.01 s gap", game, sideTrend(game, "ahead", "closing", 601)));
  scenarios.push(silentGap("silent at a 5.01 s gap behind", game, sideTrend(game, "behind", "closing", 5.01)));
  scenarios.push(silentGap("silent with no trend data", game, null));
  scenarios.push(silentGap("silent while the tracker is waiting", game, trend({ state: "waiting" })));
  if (game === "ac-evo") {
    scenarios.push({
      name: "ac-evo fires when session type is unknown or a practice session",
      steps: [
        gapStep(game, 1_000, sideTrend(game, "ahead", "closing"), { "session.session-type": undefined }),
        gapStep(game, 90_000, sideTrend(game, "ahead", "closing"), { "session.session-type": "practice" }),
      ],
      emits: [["gap-ahead-closing"], ["gap-ahead-closing"]],
      drafts: [[gapDraft(game, "ahead", "closing", "gap-ahead-closing")], [gapDraft(game, "ahead", "closing", "gap-ahead-closing")]],
    });
  }
  for (const closer of timingClosers(game)) {
    scenarios.push(silentGap(`silent when ${closer.name}`, game, sideTrend(game, "ahead", "closing"), closer));
  }
  return scenarios;
};

const cars = (...gaps: number[]) => gaps.map((gapS, index) => ({ carId: String(index + 4), gapS }));
const battleScenarios = (game: GameId): Scenario[] => {
  const draft: EmittedDraft = {
    variant: "battle-ahead", subjectId: "battle-ahead", evidenceSemanticIds: GAP_EVIDENCE[game]!,
    payload: { carCount: 2, gapSeconds: 8 },
  };
  const close = trend({ carsAhead: cars(8, 8.8) });
  const scenarios: Scenario[] = [{
    name: "fires after two cars within 10 s stay within 1 s of each other for 5 s",
    steps: [1_000, 5_999, 6_000].map((ms) => gapStep(game, ms, close)),
    emits: [[], [], ["battle-ahead"]], drafts: [[], [], [draft]],
  }, {
    name: "counts a third car within 1 s of the second",
    steps: [1_000, 6_000].map((ms) => gapStep(game, ms, trend({ carsAhead: cars(8, 8.8, 9.6) }))),
    emits: [[], ["battle-ahead"]],
    drafts: [[], [{ ...draft, payload: { carCount: 3, gapSeconds: 8 } }]],
  }, {
    name: "gives the gap to the next car when the pair is more than 10 s ahead",
    steps: [1_000, 6_000].map((ms) => gapStep(game, ms, trend({ carsAhead: cars(12, 12.8) }))),
    emits: [[], ["battle-ahead"]],
    drafts: [[], [{ ...draft, payload: { distant: true, gapSeconds: 12 } }]],
  }, {
    name: "silent when the first car is only 2.99 s ahead",
    steps: [1_000, 10_000].map((ms) => gapStep(game, ms, trend({ carsAhead: cars(2.99, 3.5) }))), emits: [[], []],
  }, {
    name: "silent when the pair is 1.01 s apart",
    steps: [1_000, 10_000].map((ms) => gapStep(game, ms, trend({ carsAhead: cars(12, 13.01) }))), emits: [[], []],
  }, {
    name: "silent for a single car ahead",
    steps: [1_000, 10_000].map((ms) => gapStep(game, ms, trend({ carsAhead: cars(12) }))), emits: [[], []],
  }];
  for (const closer of timingClosers(game)) {
    scenarios.push({
      name: `silent when ${closer.name}`,
      steps: [1_000, 10_000].map((ms) => gapStep(game, ms, close, closer.values, closer.context)), emits: [[], []],
    });
  }
  return scenarios;
};

const incidentScenarios = (game: GameId): Scenario[] => {
  const draft = (variant: string, id: string, carCount: number): EmittedDraft => ({
    variant, subjectId: `incident:${id}`, evidenceSemanticIds: INCIDENT_EVIDENCE,
    payload: { carCount, corner: "turn 10", afterCorner: false, ahead: true },
  });
  const scenarios: Scenario[] = [{
    name: "incident-crash: a lone crash is announced once it has been stopped a second",
    steps: [gapStep(game, 999, trend({ incidents: [crash("c1", 0)] })), gapStep(game, 2_000, trend({ incidents: [crash("c1", 1_000)] })), gapStep(game, 5_000, trend({ incidents: [crash("c1", 1_000)] }))],
    emits: [[], ["incident-crash"], []], drafts: [[], [draft("incident-crash", "c1", 1)], []],
  }];
  if (game === "lmu") {
    scenarios.push({
      name: "a pileup is not announced", steps: [gapStep(game, 1_000, trend({ incidents: [pileup("p1", 1_000)] }))], emits: [[]],
    });
  } else {
    scenarios.push({
      name: "incident-pileup: a group of 3 stopped cars is announced at once",
      steps: [gapStep(game, 1_000, trend({ incidents: [pileup("p1", 1_000)] }))], emits: [["incident-pileup"]], drafts: [[draft("incident-pileup", "p1", 3)]],
    });
  }
  scenarios.push({
    name: "incident-crash: an incident behind or past 500 m is not announced",
    steps: [gapStep(game, 4_000, trend({ incidents: [{ ...crash("c2", 0), distanceM: -10 }, { ...pileup("p2", 0), distanceM: 500.01 }] }))],
    emits: [[]],
  });
  scenarios.push({
    name: "silent while the player is parked",
    steps: [gapStep(game, 4_000, trend({ incidents: [crash("c1", 1_000)] }), { "motion.speed": 0 })], emits: [[]],
  });
  scenarios.push({ name: "silent without incidents", steps: [gapStep(game, 4_000, trend())], emits: [[]] });
  for (const closer of [...TRAFFIC_COMMON, ...TRAFFIC_CLOSERS[game]!]) {
    scenarios.push({
      name: `silent when ${closer.name}`,
      steps: [gapStep(game, 4_000, trend({ incidents: [crash("c1", 1_000)] }), closer.values, closer.context)], emits: [[]],
    });
  }
  return scenarios;
};

const hazardScenarios = (game: GameId): Scenario[] => {
  const draft = (variant: string, distanceM: number): EmittedDraft => ({
    variant, subjectId: "hazard:12", evidenceSemanticIds: HAZARD_EVIDENCE, payload: { carCount: 1, distanceM },
  });
  const scenarios: Scenario[] = [{
    name: "hazard-stopped-ahead: a stopped car within 8 seconds with the player above 20 m/s",
    steps: [gapStep(game, 1_000, trend({ trafficAhead: [hazard("12", 400, "stopped")] }))], emits: [["hazard-stopped-ahead"]], drafts: [[draft("hazard-stopped-ahead", 400)]],
  }, {
    name: "hazard-stopped-ahead: a stopped car within 8 seconds at higher speed",
    steps: [gapStep(game, 1_000, trend({ trafficAhead: [hazard("12", 800, "stopped")] }), { "motion.speed": 100 })],
    emits: [["hazard-stopped-ahead"]], drafts: [[draft("hazard-stopped-ahead", 800)]],
  }, {
    name: "hazard-stopped-ahead: carries an off-track location beyond 250 m",
    steps: [gapStep(game, 1_000, trend({ trafficAhead: [{ ...hazard("12", 300, "stopped"), side: "right", blocking: false, coverage: 0, clearSide: "left" }] }))],
    emits: [["hazard-stopped-ahead"]],
    drafts: [[{ ...draft("hazard-stopped-ahead", 300), payload: { carCount: 1, distanceM: 300, side: "right", blocking: false, coverage: 0, clearSide: "left" } }]],
  }, {
    name: "hazard-slow-ahead: a slow car within 8 seconds",
    steps: [gapStep(game, 1_000, trend({ trafficAhead: [hazard("12", 320, "slow")] }))], emits: [["hazard-slow-ahead"]], drafts: [[draft("hazard-slow-ahead", 320)]],
  }, {
    name: "silent beyond 8 seconds to a stopped or slow car",
    steps: [gapStep(game, 1_000, trend({ trafficAhead: [hazard("12", 400.01, "stopped")] })), gapStep(game, 2_000, trend({ trafficAhead: [hazard("12", 320.01, "slow")] }))],
    emits: [[], []],
  }, {
    name: "silent below 20 m/s", steps: [gapStep(game, 1_000, trend({ trafficAhead: [hazard("12", 100, "stopped")] }), { "motion.speed": 19.99 })], emits: [[]],
  }, {
    name: "silent without a gap trend", steps: [gapStep(game, 1_000, null)], emits: [[]],
  }];
  for (const closer of [...TRAFFIC_COMMON, ...TRAFFIC_CLOSERS[game]!]) {
    scenarios.push({
      name: `silent when ${closer.name}`,
      steps: [gapStep(game, 1_000, trend({ trafficAhead: [hazard("12", 100, "stopped")] }), closer.values, closer.context)], emits: [[]],
    });
  }
  return scenarios;
};

const plainStep = (game: GameId, values: Values, ms: number): HandlerStep => ({ values: raceValues(game, values), sessionTimeMs: ms, context: context() });

const lapsFrame = (carIndexes: unknown, laps: unknown): Values => ({ "race.competitor.car-index": carIndexes, "race.competitor.laps-complete": laps });
const opponentLapScenarios = (game: GameId): Scenario[] => [{
  name: "first frame is silent, a rival whose lap count rises fires",
  steps: [plainStep(game, lapsFrame([1, 2], [3, 3]), 1_000), plainStep(game, lapsFrame([1, 2], [4, 3]), 2_000)],
  emits: [[], ["opponent-lap-completed"]],
  drafts: [[], [{ variant: "opponent-lap-completed", payload: { competitorIndex: 1, lap: 4 }, evidenceSemanticIds: ["race.competitor.car-index", "race.competitor.laps-complete"] }]],
}, {
  name: "silent while lap counts stay unchanged",
  steps: [plainStep(game, lapsFrame([1, 2], [3, 3]), 1_000), plainStep(game, lapsFrame([1, 2], [3, 3]), 2_000)], emits: [[], []],
}];

const multiValues = (game: GameId, distance: number, rival: { classId?: string; inPits?: boolean | null; playerClass?: string; speed?: number; yaw?: number; lateral?: number } = {}): Values => {
  const { classId = "hypercar", inPits = false, playerClass = "gt3", speed, yaw = Math.PI / 2, lateral = 0 } = rival;
  const position = { "motion.position-x": 0, "motion.position-z": 0 };
  if (game === "lmu") return {
    ...position, "motion.yaw": Math.PI / 2, "identity.player-car-index": 3,
    "race.competitor.car-index": [3, 7], "race.competitor.car-class-id": [playerClass, classId], "race.competitor.in-pits": [false, inPits],
    "motion.competitor.position-x": [0, distance], "motion.competitor.position-z": [0, lateral],
    ...(speed === undefined ? {} : { "motion.competitor.speed": [50, speed], "motion.competitor.yaw": [Math.PI / 2, yaw] }),
  };
  return {
    ...position, "identity.player-car-class-id": playerClass,
    "race.competitor.car-class-id": [classId], "race.competitor.car-index": [7], "race.competitor.connected": [true],
    "race.competitor.pit-status": [inPits ? "in_pit" : "out"], "motion.competitor.position-x": [distance], "motion.competitor.position-z": [0],
  };
};
const lapDistanceValues = (offsetM: number, { classId = "LMP2", bestLap = 90 } = {}): Values => ({
  "race.is-race-on": true, "identity.player-car-index": 3, "timing.lap-fraction": 0.5, "timing.track-length": 5_000,
  "race.competitor.car-index": [3, 7], "race.competitor.car-class-id": ["GT3", classId],
  "race.competitor.pit-status": ["out", "out"], "race.competitor.track-location": ["on-track", "on-track"],
  "timing.competitor.best-lap-time": [100, bestLap],
  "timing.competitor.lap-fraction": Array.from({ length: 8 }, (_, car) => car === 7 ? 0.5 + offsetM / 5_000 : 0),
});
const LAP_DISTANCE_CLOSERS: Closer[] = [
  { name: "the player is spectating", context: { spectating: true } },
  { name: "caution is active", context: { caution: true } },
  { name: "session state is not 4", values: { "session.session-state": 3 } },
  { name: "on pit road", values: { "race.on-pit-road": true } },
  { name: "the player is off track", values: { "race.is-race-on": false } },
];
const lapDistanceMulticlassScenarios = (): Scenario[] => {
  const steps = (offsets: number[], rival: Parameters<typeof lapDistanceValues>[1] = {}, closer: Partial<Closer> = {}): HandlerStep[] =>
    offsets.map((offset, i) => ({
      values: raceValues("iracing", { ...lapDistanceValues(offset, rival), ...closer.values }), sessionTimeMs: (i + 1) * 1_000, context: context(undefined, closer.context),
    }));
  const draft = (payload: object): EmittedDraft =>
    ({ variant: "multiclass-traffic", subjectId: "7", payload: { competitorIndex: 7, ...payload }, evidenceSemanticIds: LAP_DISTANCE_MULTICLASS_EVIDENCE });
  return [
    { name: "calls a faster class behind once as it closes", steps: steps([-120, -95, -80]), emits: [[], ["multiclass-traffic"], []], drafts: [[], [draft({ behind: true, faster: true })], []] },
    { name: "calls a slower class ahead once as it closes", steps: steps([120, 95, 80], { bestLap: 110 }), emits: [[], ["multiclass-traffic"], []], drafts: [[], [draft({})], []] },
    { name: "silent for a same-class car at the same distance", steps: steps([-120, -95], { classId: "GT3" }), emits: [[], []] },
    ...LAP_DISTANCE_CLOSERS.map((closer): Scenario => ({ name: `silent when ${closer.name}`, steps: steps([-120, -95], {}, closer), emits: [[], []] })),
  ];
};
const multiclassScenarios = (game: GameId): Scenario[] => {
  if (game === "iracing") return lapDistanceMulticlassScenarios();
  const steps = (distances: number[], rival: Parameters<typeof multiValues>[2] = {}): HandlerStep[] =>
    distances.map((distance, i) => plainStep(game, multiValues(game, distance, rival), (i + 1) * 1_000));
  const draft: EmittedDraft = { variant: "multiclass-traffic", subjectId: "7", payload: { competitorIndex: 7 }, evidenceSemanticIds: game === "lmu" ? PLAYER_ROW_MULTICLASS_EVIDENCE : MULTICLASS_EVIDENCE };
  const scenarios: Scenario[] = [{
    name: "fires once when a different-class car closes to within 25 m",
    steps: steps([40, 24, 20]), emits: [[], ["multiclass-traffic"], []], drafts: [[], [draft], []],
  }, {
    name: "silent for a same-class car at the same distance", steps: steps([40, 24], { classId: "gt3" }), emits: [[], []],
  }];
  if (game !== "lmu") return scenarios;
  scenarios.push(
    { name: "silent for a different-class car in the pits", steps: steps([40, 24], { inPits: true }), emits: [[], []] },
    { name: "silent for a car with unknown pit state", steps: steps([40, 24], { inPits: null }), emits: [[], []] },
    { name: "says when the car closes from behind", steps: steps([-40, -24]), emits: [[], ["multiclass-traffic"]], drafts: [[], [{ ...draft, payload: { competitorIndex: 7, behind: true, faster: true } }]] },
    { name: "says a slower class behind without calling it faster", steps: steps([-40, -24], { classId: "GT3", playerClass: "LMP2_ELMS", speed: 60 }), emits: [[], ["multiclass-traffic"]], drafts: [[], [{ ...draft, payload: { competitorIndex: 7, behind: true } }]] },
    { name: "calls a faster class once from three seconds behind until it has passed and gone", steps: steps([-200, -179, -190, -150, -20, 20, 200, 280, -200, -170], { classId: "Hyper", speed: 60 }), emits: [[], ["multiclass-traffic"], [], [], [], [], [], [], [], ["multiclass-traffic"]], drafts: [[], [{ ...draft, payload: { competitorIndex: 7, behind: true, faster: true } }], [], [], [], [], [], [], [], [{ ...draft, payload: { competitorIndex: 7, behind: true, faster: true } }]] },
    { name: "silent for a faster class far ahead", steps: steps([200, 150], { speed: 60 }), emits: [[], []] },
    { name: "silent for a faster class on a parallel stretch", steps: steps([-170, -150], { speed: 60, lateral: 40 }), emits: [[], []] },
    { name: "silent for a faster class driving the other way", steps: steps([-170, -150], { speed: 60, yaw: -Math.PI / 2 }), emits: [[], []] },
    { name: "silent for a far car of an unrecognised class", steps: steps([-170, -150], { speed: 60, classId: "cup" }), emits: [[], []] },
    { name: "silent while the distance opens", steps: steps([10, 20]), emits: [[], []] },
    { name: "silent when the player class is unknown", steps: steps([40, 24], { playerClass: "" }), emits: [[], []] },
    { name: "silent when the rival class is unknown", steps: steps([40, 24], { classId: "" }), emits: [[], []] },
    { name: "re-arms after the car leaves range", steps: steps([40, 24, 40, 24]), emits: [[], ["multiclass-traffic"], [], ["multiclass-traffic"]], drafts: [[], [draft], [], [draft]] },
  );
  for (const closer of [...TRAFFIC_COMMON, ...TRAFFIC_CLOSERS[game]!]) {
    scenarios.push({
      name: `silent when ${closer.name}`,
      steps: [40, 24].map((distance, i) => ({ values: raceValues(game, { ...multiValues(game, distance), ...closer.values }), sessionTimeMs: (i + 1) * 1_000, context: context(undefined, closer.context) })),
      emits: [[], []],
    });
  }
  return scenarios;
};

const heavyTrafficScenarios = (game: GameId): Scenario[] => {
  const close = (ms: number, count: number, values: Values = {}, over: StepContext = {}) => gapStep(game, ms, trend({ carsCloseAhead: count }), values, over);
  const fired = { variant: "heavy-traffic-ahead", payload: {}, evidenceSemanticIds: ["motion.speed"] };
  const scenarios: Scenario[] = [{
    name: "emits once at three close cars and holds while two or more remain",
    steps: [close(1_000, 3), close(2_000, 4), close(3_000, 2), close(4_000, 3)],
    emits: [["heavy-traffic-ahead"], [], [], []], drafts: [[fired], [], [], []],
  }, {
    name: "re-arms once fewer than two close cars remain",
    steps: [close(1_000, 3), close(2_000, 1), close(3_000, 3)],
    emits: [["heavy-traffic-ahead"], [], ["heavy-traffic-ahead"]],
  }, {
    name: "silent below three close cars",
    steps: [close(1_000, 2), close(2_000, 0)], emits: [[], []],
  }, {
    name: "silent below 20 m/s", steps: [close(1_000, 3, { "motion.speed": 19.99 })], emits: [[]],
  }, {
    name: "silent without a gap trend", steps: [gapStep(game, 1_000, null)], emits: [[]],
  }];
  for (const closer of [...TRAFFIC_COMMON, ...TRAFFIC_CLOSERS[game]!]) {
    scenarios.push({ name: `silent when ${closer.name}`, steps: [close(1_000, 3, closer.values, closer.context)], emits: [[]] });
  }
  return scenarios;
};

const riskyCar = (carId: string, incidentCount: number, trackCutCount = 0): LiveRiskyCar => ({ carId, level: riskLevelFor({ incidentCount, trackCutCount }) as LiveRiskyCar["level"], incidentCount, trackCutCount, driverName: "Ann", carNumber: "7" });
const riskyDriverScenarios = (game: GameId): Scenario[] => {
  const near = (ms: number, side: Side, gapS: number, incidentCount = 2, values: Values = {}, over: StepContext = {}) =>
    gapStep(game, ms, trend({ [side]: neighbour("6", gapS, null, null), riskyCars: incidentCount >= 1 ? [riskyCar("6", incidentCount)] : [] }), values, over);
  const fired = (variant: string, reason = "incidents", level = "medium") => ({ variant, payload: { carId: "6", driverName: "Ann", carNumber: "7", reason, level }, evidenceSemanticIds: ["motion.speed"] });
  const scenarios: Scenario[] = [{
    name: "emits once on approach of a risky car ahead and holds while it stays within 3 s",
    steps: [near(1_000, "ahead", 2.5), near(2_000, "ahead", 1)],
    emits: [["risky-driver-ahead"], []], drafts: [[fired("risky-driver-ahead")], []],
  }, {
    name: "uses the behind variant for a risky car behind",
    steps: [near(1_000, "behind", 3)], emits: [["risky-driver-behind"]], drafts: [[fired("risky-driver-behind")]],
  }, {
    name: "names track cutting as the reason for a car flagged by cuts",
    steps: [gapStep(game, 1_000, trend({ ahead: neighbour("6", 2, null, null), riskyCars: [riskyCar("6", 0, 3)] }))],
    emits: [["risky-driver-ahead"]], drafts: [[fired("risky-driver-ahead", "track-cuts")]],
  }, {
    name: "names both reasons for a car with incidents and cuts",
    steps: [gapStep(game, 1_000, trend({ ahead: neighbour("6", 2, null, null), riskyCars: [riskyCar("6", 2, 4)] }))],
    emits: [["risky-driver-ahead"]], drafts: [[fired("risky-driver-ahead", "both", "high")]],
  }, {
    name: "grades a car with three incidents as high risk",
    steps: [near(1_000, "ahead", 2, 3)], emits: [["risky-driver-ahead"]], drafts: [[fired("risky-driver-ahead", "incidents", "high")]],
  }, {
    name: "silent for a car with only low risk (two cuts)",
    steps: [gapStep(game, 1_000, trend({ ahead: neighbour("6", 2, null, null), riskyCars: [riskyCar("6", 0, 2)] }))], emits: [[]],
  }, {
    name: "silent for a car with one incident", steps: [near(1_000, "ahead", 1, 1)], emits: [[]],
  }, {
    name: "silent beyond 3 s", steps: [near(1_000, "ahead", 3.01), near(2_000, "behind", 8)], emits: [[], []],
  }, {
    name: "re-arms after leaving 3 s but repeats only after 120 s",
    steps: [near(1_000, "ahead", 2), near(2_000, "ahead", 5), near(3_000, "ahead", 2), near(100_000, "ahead", 5), near(110_000, "ahead", 2), near(120_000, "ahead", 5), near(121_000, "ahead", 2)],
    emits: [["risky-driver-ahead"], [], [], [], [], [], ["risky-driver-ahead"]],
  }, {
    name: "silent for a risky car that pulls away ahead, until it stops doing so",
    steps: [gapStep(game, 1_000, trend({ ahead: neighbour("6", 2, null, -0.1), riskyCars: [riskyCar("6", 2)] })), near(2_000, "ahead", 2)],
    emits: [[], ["risky-driver-ahead"]],
  }, {
    name: "silent below 20 m/s", steps: [near(1_000, "ahead", 2, 2, { "motion.speed": 19.99 })], emits: [[]],
  }, {
    name: "silent without a gap trend", steps: [gapStep(game, 1_000, null)], emits: [[]],
  }];
  for (const closer of [...TRAFFIC_COMMON, ...TRAFFIC_CLOSERS[game]!]) {
    scenarios.push({ name: `silent when ${closer.name}`, steps: [near(1_000, "ahead", 2, 2, closer.values, closer.context)], emits: [[]] });
  }
  return scenarios;
};

const swapValues = (drivers: unknown[]): Values => ({
  "race.competitor.car-index": [0, 7], "race.competitor.driver-id": drivers, "race.competitor.connected": [true, true],
});
const driverScenarios = (game: GameId): Scenario[] => [{
  name: "fires when a connected car's driver id changes between frames",
  steps: [plainStep(game, swapValues(["0:0", "7:0"]), 1_000), plainStep(game, swapValues(["0:0", "7:1"]), 2_000), plainStep(game, swapValues(["0:0", "7:1"]), 3_000)],
  emits: [[], ["driver-changed"], []],
  drafts: [[], [{
    variant: "driver-changed", subjectId: "7", payload: { competitorIndex: 7, previousDriverId: "7:0", driverId: "7:1" },
    evidenceSemanticIds: ["race.competitor.car-index", "race.competitor.driver-id", "race.competitor.connected"],
  }], []],
}, {
  name: "silent while the drivers stay the same",
  steps: [plainStep(game, swapValues(["0:0", "7:0"]), 1_000), plainStep(game, swapValues(["0:0", "7:0"]), 2_000)], emits: [[], []],
}];

const radarFrame = (left: RadarSideCount, right: RadarSideCount, state: LiveRadarData["state"] = "live"): LiveRadarData => ({
  version: 1, source: "positions", state, rangeM: 20, player: { lengthM: 4.5, widthM: 2 }, beepFarM: 15, cars: [], left, right,
});
const radarStep = (game: GameId, radar: LiveRadarData | null, ms: number): HandlerStep =>
  ({ values: raceValues(game), sessionTimeMs: ms, context: context(undefined, { radar }) });

const radarSpotterScenarios = (game: GameId): Scenario[] => {
  const draft = (previous: number[], current: number[]): EmittedDraft =>
    ({ variant: "spotter-position", payload: { previous, current }, evidenceSemanticIds: [] });
  return [{
    name: "first live radar reading arms silently, then a left/right count change fires with previous and current",
    steps: [radarFrame(0, 0), radarFrame(0, 0), radarFrame(1, 0), radarFrame(1, 0), radarFrame(1, 1)].map((radar, i) => radarStep(game, radar, (i + 1) * 1_000)),
    emits: [[], [], ["spotter-position"], [], ["spotter-position"]],
    drafts: [[], [], [draft([0, 0], [1, 0])], [], [draft([1, 0], [1, 1])]],
  }, {
    name: "silent while the radar is absent or waiting, and re-arms when it comes back",
    steps: [radarStep(game, null, 1_000), radarStep(game, radarFrame(1, 0, "waiting"), 2_000), radarStep(game, radarFrame(1, 0), 3_000), radarStep(game, radarFrame(0, 0, "waiting"), 4_000), radarStep(game, radarFrame(0, 1), 5_000)],
    emits: [[], [], [], [], []],
  }];
};

const spotterScenarios = (game: GameId): Scenario[] => {
  if (game !== "iracing") return radarSpotterScenarios(game);
  const draft = (previous: number, current: number): EmittedDraft =>
    ({ variant: "spotter-position", payload: { previous, current }, evidenceSemanticIds: ["identity.car-left-right"] });
  const spot = (value: number, ms: number) => plainStep(game, { "identity.car-left-right": value }, ms);
  return [{
    name: "first reading arms silently, then a change fires with previous and current",
    steps: [spot(1, 1_000), spot(1, 2_000), spot(4, 3_000), spot(4, 4_000), spot(1, 5_000)],
    emits: [[], [], ["spotter-position"], [], ["spotter-position"]],
    drafts: [[], [], [draft(1, 4)], [], [draft(4, 1)]],
  }, {
    name: "silent when the native reading is absent",
    steps: [plainStep(game, {}, 1_000), plainStep(game, {}, 2_000)], emits: [[], []],
  }];
};

const lapPaceScenarios = (game: GameId): Scenario[] => {
  const paced = (lastLapS: number | null, ahead: number | null, behind: number | null) => trend({
    playerPace: lastLapS === null ? null : { lastLapS, bestLapS: null, lastLapDeltaS: null, bestLapDeltaS: null, source: "native" },
    ahead: { ...neighbour("6", 2, null, null), pace: ahead === null ? null : { lastLapS: 90 + ahead, bestLapS: null, lastLapDeltaS: ahead, bestLapDeltaS: null, source: "native" } },
    behind: { ...neighbour("7", 3, null, null), pace: behind === null ? null : { lastLapS: 90 + behind, bestLapS: null, lastLapDeltaS: behind, bestLapDeltaS: null, source: "native" } },
  });
  const draft = (side: Side, deltaS: number): EmittedDraft => ({
    variant: "lap-pace-neighbour", subjectId: side, evidenceSemanticIds: GAP_EVIDENCE[game]!, payload: { side, deltaS, source: "native" },
  });
  return [{
    name: "a transient missing or below-threshold reading does not repeat the same pace",
    steps: [
      gapStep(game, 1_000, paced(90, -0.4, 0.4)), gapStep(game, 100_000, paced(91, -0.4, 0.5)),
      gapStep(game, 101_000, paced(91, -0.04, null)), gapStep(game, 102_000, paced(91, -0.4, 0.5)),
    ],
    emits: [[], ["lap-pace-neighbour", "lap-pace-neighbour"], [], []],
    drafts: [[], [draft("ahead", -0.4), draft("behind", 0.5)], [], []],
  }, {
    name: "fires once per side when the player finishes a lap, for the car behind when it finishes the lap too",
    steps: [
      gapStep(game, 1_000, paced(90, -0.4, 0.5)), gapStep(game, 100_000, paced(91, -0.4, 0.5)),
      gapStep(game, 101_000, paced(91, -0.4, 0.6)), gapStep(game, 102_000, paced(91, -0.4, 0.7)),
    ],
    emits: [[], ["lap-pace-neighbour"], ["lap-pace-neighbour"], []],
    drafts: [[], [draft("ahead", -0.4)], [draft("behind", 0.6)], []],
  }, {
    name: "silent below 0.05 s, for unknown deltas, on the first observation and without a gap trend",
    steps: [gapStep(game, 1_000, paced(90, -0.4, 0.5)), gapStep(game, 100_000, paced(91, -0.04, null)), gapStep(game, 200_000, null)],
    emits: [[], [], []],
  }];
};

const SCENARIO_BUILDERS: Partial<Record<CalloutEventId, (game: GameId) => Scenario[]>> = {
  "lap-pace-neighbour": lapPaceScenarios,
  "gap-trend": gapTrendScenarios, "battle-ahead": battleScenarios, incident: incidentScenarios, hazard: hazardScenarios,
  "opponent-lap-completed": opponentLapScenarios, "multiclass-traffic": multiclassScenarios, "heavy-traffic-ahead": heavyTrafficScenarios, "risky-driver-near": riskyDriverScenarios, "driver-changed": driverScenarios,
  "proximity-spotter": spotterScenarios,
};

const speaks = (event: CalloutEventId, draft: EmittedDraft, game: GameId): boolean => {
  const messages: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => messages.push(message) });
  const semanticFrame = { simulator: game, sessionId: 1, streamId: `${game}-voice`, sequence: 1, observedAt: { domain: "wall-clock", milliseconds: 5000 }, ids: [], values: [] } as never;
  const family = CALLOUTS[event].family;
  engine.consume({
    streamId: `${game}-voice`, sessionId: "1", timelineEpoch: 1, sourceSequence: 1, sessionTimeMs: 5000,
    context: { simulator: game, sessionActive: true, formation: false, caution: false, pit: false, spectating: false } as RaceEventContextV1,
    semanticFrame,
    events: [{
      eventKey: draft.variant, family, eventId: `${game}/1/1/${family}/${draft.variant}/0`, sessionId: "1",
      timelineEpoch: 1, sourceSequence: 1, sessionTimeMs: 5000, source: raceEventSource(family), payload: draft.payload as never,
      evidenceSemanticIds: draft.evidenceSemanticIds as never,
    }],
  });
  return messages.length > 0;
};

const emittedVariants = (game: GameId, handler: FrameHandler, scenario: Scenario) => {
  const run = runHandlerSteps(game, handler, scenario.steps);
  return { run, variants: run.emitted.map((drafts) => drafts.map((draft) => draft.variant)) };
};

const supportedFrameCells = CELLS.flatMap(({ game, event, cell }) => {
  const handler = cell.status === "supported" ? frameHandlerOf(cell.handler) : undefined;
  return handler ? [{ game, event, handler }] : [];
});

test.each(GAP_GAMES.flatMap((game) => ["qualifying", "superpole"].map((type) => [game, type] as const)))("%s calls no gap to another car in %s", (game, type) => {
  const { handler } = supportedFrameCells.find((cell) => cell.game === game && cell.event === "gap-trend")!;
  const called = gapTrendScenarios(game).filter(({ emits }) => emits.flat().length > 0);
  expect(called.length).toBeGreaterThan(0);
  for (const scenario of called) {
    const inSession = (sessionType: string) => ({ ...scenario, steps: scenario.steps.map((step) => ({ ...step, values: { ...step.values, "session.session-type": sessionType } })) });
    expect(emittedVariants(game, handler, inSession("race")).variants).toEqual(scenario.emits);
    expect(emittedVariants(game, handler, inSession(type)).variants.flat()).toEqual([]);
  }
});

describe("opponents area: handlers fire and stay silent on the characterization inputs", () => {
  for (const { game, event, handler } of supportedFrameCells) {
    const scenarios = SCENARIO_BUILDERS[event]!(game);
    for (const scenario of scenarios) {
      test(`${game} ${event}: ${scenario.name}`, () => {
        const { run, variants } = emittedVariants(game, handler, scenario);
        expect(variants).toEqual(scenario.emits);
        if (scenario.drafts) expect(run.emitted).toEqual(scenario.drafts);
      });
    }
    test(`${game} ${event}: has a firing and a silent case`, () => {
      expect(scenarios.some((s) => s.emits.some((step) => step.length > 0))).toBe(true);
      expect(scenarios.some((s) => s.emits.every((step) => step.length === 0))).toBe(true);
    });
  }
});

test("repeated spotter resets emit one reset event", () => {
  const cell = AREAS["f1-2025"]["proximity-spotter"];
  const handler = cell.status === "supported" ? frameHandlerOf(cell.handler) : undefined;
  if (!handler) throw new Error("f1-2025 proximity-spotter handler is missing");
  const reset = { kind: "none" as const, left: [], right: [], reset: true };
  const steps = [1_000, 2_000, 3_000].map((sessionTimeMs) => ({
    values: raceValues("f1-2025"),
    sessionTimeMs,
    context: { spotter: reset },
  }));
  const { emitted } = runHandlerSteps("f1-2025", handler, steps);
  expect(emitted.map((drafts) => drafts.map((draft) => draft.variant))).toEqual([[], ["spotter-overlap"], []]);
});

describe("opponents area: declared variants, ids and speech", () => {
  const byHandler = new Map<FrameHandler, { game: GameId; event: CalloutEventId }[]>();
  for (const { game, event, handler } of supportedFrameCells) {
    byHandler.set(handler, [...(byHandler.get(handler) ?? []), { game, event }]);
  }
  for (const [handler, users] of byHandler) {
    const label = `${handler.event} via ${handler.method} for ${users.map((u) => u.game).join(", ")}`;
    const runs = users.flatMap(({ game, event }) => SCENARIO_BUILDERS[event]!(game).map((scenario) => ({ game, scenario, ...emittedVariants(game, handler, scenario) })));

    test(`${label}: every emitted variant is fired by a fixture and nothing else`, () => {
      const fired = new Set(runs.flatMap((r) => r.variants.flat()));
      expect(fired).toEqual(new Set(handler.emits));
    });

    test(`${label}: fixtures read every required and optional id and no readiness id`, () => {
      const read = new Set(runs.flatMap((r) => [...r.run.readIds]));
      for (const id of [...handler.requires, ...handler.optional]) expect(read.has(id)).toBe(true);
      for (const id of handler.readiness) expect(read.has(id)).toBe(false);
    });

    test(`${label}: a real voice engine speaks each emitted variant exactly when the callout table says so`, () => {
      const event: CalloutEventId = handler.event;
      for (const { game, run } of runs) {
        for (const draft of run.emitted.flat()) expect(speaks(handler.event, draft, game)).toBe(!SINGLE_BATCH_SILENT_VARIANTS.has(draft.variant));
      }
    });
  }
});

describe("opponents area: cells", () => {
  const cellsWith = (status: Cell<GameId, CalloutEventId>["status"]) =>
    CELLS.filter((c) => c.cell.status === status).map((c) => `${c.game}:${c.event}`).sort();

  test("forced noData cells are exactly the supported-today cells whose gate needs a catalog-unavailable id", () => {
    expect(cellsWith("no-data")).toEqual([
      "ac-evo:multiclass-traffic", "ac-evo:opponent-lap-completed",
      "ams2:proximity-spotter",
      "f1-2025:multiclass-traffic",
      "fm-2023:multiclass-traffic", "fm-2023:opponent-lap-completed", "fm-2023:proximity-spotter",
    ]);
  });

  test("not-built cells are the events today's code has no branch for", () => {
    expect(cellsWith("not-built")).toEqual([
      "ac-evo:driver-changed",
      "acc:hazard", "acc:incident", "acc:risky-driver-near",
      "f1-2025:hazard", "f1-2025:incident", "f1-2025:risky-driver-near",
      "iracing:hazard", "iracing:heavy-traffic-ahead", "iracing:incident", "iracing:risky-driver-near",
      "ams2:battle-ahead",
      "ams2:driver-changed", "ams2:gap-trend", "ams2:hazard", "ams2:heavy-traffic-ahead", "ams2:incident", "ams2:multiclass-traffic",
      "ams2:opponent-lap-completed", "ams2:risky-driver-near",
      "f1-2025:driver-changed",
      "fm-2023:battle-ahead", "fm-2023:driver-changed", "fm-2023:hazard", "fm-2023:heavy-traffic-ahead", "fm-2023:incident", "fm-2023:risky-driver-near",
      "gt7:battle-ahead", "gt7:driver-changed", "gt7:gap-trend", "gt7:hazard", "gt7:heavy-traffic-ahead", "gt7:incident", "gt7:multiclass-traffic",
      "gt7:opponent-lap-completed", "gt7:proximity-spotter", "gt7:risky-driver-near",
      "iracing:driver-changed",
      "lmu:driver-changed",
      "ams2:lap-pace-neighbour", "fm-2023:lap-pace-neighbour", "gt7:lap-pace-neighbour",
      "raceroom:battle-ahead", "raceroom:driver-changed", "raceroom:gap-trend", "raceroom:hazard", "raceroom:heavy-traffic-ahead",
      "raceroom:incident", "raceroom:lap-pace-neighbour", "raceroom:multiclass-traffic", "raceroom:opponent-lap-completed", "raceroom:proximity-spotter", "raceroom:risky-driver-near",
    ].sort());
  });

  test("LMU does not support incident-pileup: its incident handler emits crashes only", () => {
    const cell = AREAS.lmu.incident!;
    if (cell.status !== "supported" || cell.handler.kind !== "frame") throw new Error("lmu incident must be a supported frame handler");
    const emits: string[] = [...cell.handler.emits];
    expect(emits).toEqual(["incident-crash"]);
    expect(cell.rest["incident-pileup"]).toMatchObject({ status: "not-built", reasonCode: "no-game-branch" });
  });

  test("proximity-spotter is a radar event on the four radar games, native on iRacing and position based elsewhere", () => {
    const modes: Partial<Record<GameId, string>> = {};
    for (const { game, event, cell } of CELLS) {
      if (event !== "proximity-spotter" || cell.status !== "supported") continue;
      if (cell.handler.kind !== "radar") throw new Error(`${game} proximity-spotter must be a radar handler`);
      const emits: string[] = [...cell.handler.emits, ...(cell.handler.frame?.emits ?? [])];
      expect(emits.sort()).toEqual(Object.keys(CALLOUTS["proximity-spotter"].variants).sort());
      modes[game] = cell.handler.mode;
    }
    expect(modes).toEqual({ acc: "positions", "f1-2025": "positions", "ac-evo": "positions", lmu: "positions", iracing: "native-side" });
  });

  const FAMILY_EVENTS: Record<string, CalloutEventId[]> = {
    Timings: ["gap-trend", "battle-ahead", "incident", "hazard", "heavy-traffic-ahead", "risky-driver-near"],
    Opponents: ["opponent-lap-completed"],
    MulticlassWarnings: ["multiclass-traffic"],
    DriverSwaps: ["driver-changed"],
    Spotter: ["proximity-spotter"],
  };
  for (const [family, events] of Object.entries(FAMILY_EVENTS)) {
    const descriptor = RACE_EVENT_DETECTORS.find((item) => item.family === family)!;
    for (const game of KNOWN_GAME_IDS) {
      const handlers = events.flatMap((event) => {
        const cell = AREAS[game][event]!;
        const handler = cell.status === "supported" ? frameHandlerOf(cell.handler) : undefined;
        return handler ? [handler] : [];
      });
      if (!handlers.length) continue;
      test(`${game} ${family}: the supported handlers' requires and readiness are today's gate`, () => {
        const gate = new Set(handlers.flatMap((handler) => [...handler.requires, ...handler.readiness]));
        expect(gate).toEqual(new Set(gameRequirements(descriptor, game)));
      });
    }
  }
});
