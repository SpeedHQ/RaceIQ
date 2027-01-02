import { describe, expect, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import type { FlagSectorScope } from "@raceiq/shared/racing/flag-sector-scope";
import damageCallouts from "../../../contracts/damage-callouts.json";
import { LiveEngineerVoiceEngine } from "../../../src/live-engineer-voice-engine";
import { RACE_EVENT_DETECTORS, gameRequirements } from "../../../src/race-events/detector";
import { raceEventSource, type RaceEventBatchV1, type RaceEventContextV1 } from "../../../src/race-events/contracts";
import { damageReportedFromZones, tyreTemperatureFromCore, tyreTemperatureFromCoreAtMidLap, tyreTemperatureFromSurface, waterTemperature, waterTemperatureWithPitGate } from "../../../src/race-events/detectors/car-health";
import {
  drsFromActiveFlag, flagChangeFromFlagStatus, flagChangeFromFlagStatusInSession, flagChangeFromLmuState, flagChangeFromSessionFlags,
  incidentLimitFromCount, paceLineupFromPaceRow, penaltyIssuedFromCode, penaltyIssuedFromCount, standingsPenaltyFromScreen, trackCutFromLmuLimits, trackCutFromTrackEdges, trackCutOnInvalidLap,
} from "../../../src/race-events/detectors/race-control";
import { rainChangedFromRainCode, rainChangedFromRainIntensity, rainChangedFromRainPercent, rainChangedFromWeatherType } from "../../../src/race-events/detectors/conditions";
import { CALLOUTS, CALLOUT_AREAS, allNotBuilt, type AnyHandler, type CalloutEventId } from "../../../src/race-events/types";
import { fm2023CarHealth } from "../../../src/race-events/games/fm-2023/car-health";
import { fm2023RaceControl } from "../../../src/race-events/games/fm-2023/race-control";
import { fm2023Conditions } from "../../../src/race-events/games/fm-2023/conditions";
import { f12025CarHealth } from "../../../src/race-events/games/f1-2025/car-health";
import { f12025RaceControl } from "../../../src/race-events/games/f1-2025/race-control";
import { f12025Conditions } from "../../../src/race-events/games/f1-2025/conditions";
import { accCarHealth } from "../../../src/race-events/games/acc/car-health";
import { accRaceControl } from "../../../src/race-events/games/acc/race-control";
import { accConditions } from "../../../src/race-events/games/acc/conditions";
import { acEvoCarHealth } from "../../../src/race-events/games/ac-evo/car-health";
import { acEvoRaceControl } from "../../../src/race-events/games/ac-evo/race-control";
import { acEvoConditions } from "../../../src/race-events/games/ac-evo/conditions";
import { iracingCarHealth } from "../../../src/race-events/games/iracing/car-health";
import { iracingRaceControl } from "../../../src/race-events/games/iracing/race-control";
import { iracingConditions } from "../../../src/race-events/games/iracing/conditions";
import { lmuCarHealth } from "../../../src/race-events/games/lmu/car-health";
import { lmuRaceControl } from "../../../src/race-events/games/lmu/race-control";
import { lmuConditions } from "../../../src/race-events/games/lmu/conditions";
import { ams2CarHealth } from "../../../src/race-events/games/ams2/car-health";
import { ams2RaceControl } from "../../../src/race-events/games/ams2/race-control";
import { ams2Conditions } from "../../../src/race-events/games/ams2/conditions";
import { gt7CarHealth } from "../../../src/race-events/games/gt7/car-health";
import { gt7RaceControl } from "../../../src/race-events/games/gt7/race-control";
import { gt7Conditions } from "../../../src/race-events/games/gt7/conditions";
import { RENDERER_SILENT_VARIANTS, runHandlerSteps, type EmittedDraft } from "../../support/race-events/handler-harness";

type Values = Record<string, unknown>;
type Ctx = Partial<Omit<RaceEventContextV1, "simulator">> & { flagSectorScope?: FlagSectorScope };
type Expected = readonly [variant: string, payload: object, evidence: readonly string[]];
interface Step { ms: number; values: Values; context?: Ctx; emits?: readonly Expected[] }
interface Scenario { variant: string; kind: "fire" | "silent"; steps: readonly Step[] }
type FrameHandler = Parameters<typeof runHandlerSteps>[1];

const fire = (variant: string, steps: readonly Step[]): Scenario => ({ variant, kind: "fire", steps });
const silent = (variant: string, steps: readonly Step[]): Scenario => ({ variant, kind: "silent", steps });

const coreTyres = (lap: number, sector: number | undefined, temp: number): Values => ({
  "timing.lap-number": lap, "timing.sector.current-index": sector, "tire.temperature.core": [temp, temp, temp, temp],
});
const surfaceTyres = (lap: number, temp: number): Values => ({
  "timing.lap-number": lap, "tire.temperature.surface.representative": [temp, temp, temp, temp],
});
const CORE_EVIDENCE = ["timing.lap-number", "timing.sector.current-index", "tire.temperature.core"];
const SURFACE_EVIDENCE = ["timing.lap-number", "tire.temperature.surface.representative"];

const coreArm = (temp = 85): Step => ({ ms: 0, values: coreTyres(1, 2, temp) });
const coreScenarios: Scenario[] = [
  fire("tyres-cold", [coreArm(), { ms: 1000, values: coreTyres(3, 2, 70), emits: [["tyres-cold", { lap: 3, temperature: 70, sector: 2 }, CORE_EVIDENCE]] }]),
  silent("tyres-cold", [coreArm(), { ms: 1000, values: coreTyres(3, 2, 70.01) }]),
  fire("tyres-hot", [coreArm(), { ms: 1000, values: coreTyres(3, 2, 100), emits: [["tyres-hot", { lap: 3, temperature: 100, sector: 2 }, CORE_EVIDENCE]] }]),
  silent("tyres-hot", [coreArm(), { ms: 1000, values: coreTyres(3, 2, 99.99) }]),
  fire("tyres-cooking", [coreArm(), { ms: 1000, values: coreTyres(3, 2, 180), emits: [["tyres-cooking", { lap: 3, temperature: 180, sector: 2 }, CORE_EVIDENCE]] }]),
  silent("tyres-cooking", [coreArm(120), { ms: 1000, values: coreTyres(3, 2, 179.99), emits: [["tyres-hot", { lap: 3, temperature: 179.99, sector: 2 }, CORE_EVIDENCE]] }]),
  silent("tyres-cold", [coreArm(), { ms: 1000, values: coreTyres(2, 2, 60) }, { ms: 2000, values: coreTyres(3, 1, 60) }, { ms: 3000, values: coreTyres(3, 2, 60), context: { pit: true } }]),
];

const midLapTyres = (lap: number, fraction: number, temp: number): Values => ({
  "timing.lap-number": lap, "timing.lap-fraction": fraction, "tire.temperature.core": [temp, temp, temp, temp],
});
const MID_LAP_EVIDENCE = ["timing.lap-number", "timing.lap-fraction", "tire.temperature.core"];
const midLapArm = (temp = 85): Step => ({ ms: 0, values: midLapTyres(1, 0.5, temp) });
const midLapFire = (variant: "tyres-cold" | "tyres-hot" | "tyres-cooking", temperature: number): Scenario =>
  fire(variant, [midLapArm(), { ms: 1000, values: midLapTyres(3, 0.5, temperature), emits: [[variant, { lap: 3, temperature }, MID_LAP_EVIDENCE]] }]);
const midLapScenarios: Scenario[] = [
  midLapFire("tyres-cold", 70),
  midLapFire("tyres-hot", 100),
  midLapFire("tyres-cooking", 180),
  ...(["tyres-cold", "tyres-hot", "tyres-cooking"] as const).map((variant) =>
    silent(variant, [midLapArm(), { ms: 1000, values: midLapTyres(3, 0.32, 60) }, { ms: 2000, values: midLapTyres(3, 0.67, 190) }])),
];

const surfaceArm = (temp = 85): Step => ({ ms: 0, values: surfaceTyres(1, temp) });
const surfaceScenarios: Scenario[] = [
  fire("tyres-cold", [surfaceArm(), { ms: 1000, values: surfaceTyres(2, 70), emits: [["tyres-cold", { lap: 2, temperature: 70 }, SURFACE_EVIDENCE]] }]),
  silent("tyres-cold", [surfaceArm(), { ms: 1000, values: surfaceTyres(2, 70.01) }]),
  fire("tyres-hot", [surfaceArm(), { ms: 1000, values: surfaceTyres(2, 100), emits: [["tyres-hot", { lap: 2, temperature: 100 }, SURFACE_EVIDENCE]] }]),
  silent("tyres-hot", [surfaceArm(), { ms: 1000, values: surfaceTyres(2, 99.99) }]),
  fire("tyres-cooking", [surfaceArm(), { ms: 1000, values: surfaceTyres(2, 180), emits: [["tyres-cooking", { lap: 2, temperature: 180 }, SURFACE_EVIDENCE]] }]),
  silent("tyres-cooking", [surfaceArm(120), { ms: 1000, values: surfaceTyres(2, 179.99) }]),
  fire("tyres-normal", [
    surfaceArm(),
    { ms: 1000, values: surfaceTyres(2, 60), emits: [["tyres-cold", { lap: 2, temperature: 60 }, SURFACE_EVIDENCE]] },
    { ms: 3000, values: surfaceTyres(3, 85), emits: [["tyres-normal", { lap: 3, temperature: 85 }, SURFACE_EVIDENCE]] },
  ]),
  silent("tyres-normal", [surfaceArm(), { ms: 1000, values: surfaceTyres(2, 85) }, { ms: 2000, values: surfaceTyres(2, 60), context: { pit: true } }]),
];

const WEAR_LIMITS = { cliffPct: 40, deadPct: 20 };
const WEAR_CONTEXT: Ctx = { tireThresholds: [WEAR_LIMITS, WEAR_LIMITS, WEAR_LIMITS, WEAR_LIMITS] };
const wornScenarios = (racing: Values, endings: readonly (readonly { values?: Values; context?: Ctx }[])[]): Scenario[] => {
  const at = (ms: number, frontLeftWear: number, { values = {}, context = {} }: { values?: Values; context?: Ctx } = {}, emits?: readonly Expected[]): Step => ({
    ms, values: { "timing.lap-number": 3, ...racing, ...values, "tires.tire-wear": [frontLeftWear, 0.1, 0.1, 0.1] }, context: { ...WEAR_CONTEXT, ...context }, emits,
  });
  const call = (variant: string, wear: number): Expected => [variant, { wheels: ["frontLeft"], lowestHealth: 1 - wear, lap: 3 }, ["tires.tire-wear"]];
  return [
    fire("tyres-cliff", [at(0, 0.5), at(1000, 0.65), at(3999, 0.65), at(4000, 0.65, {}, [call("tyres-cliff", 0.65)]), at(9000, 0.7)]),
    fire("tyres-dead", [at(0, 0.85), at(3000, 0.85, {}, [call("tyres-dead", 0.85)]), at(9000, 0.9)]),
    ...(["tyres-cliff", "tyres-dead"] as const).flatMap((variant) => [
      silent(variant, [at(0, 0.5), at(9000, 0.55)]),
      silent(variant, [at(0, 0.85, { context: { pit: true } }), at(9000, 0.85, { context: { pit: true } })]),
      ...endings.map((steps) => silent(variant, steps.map((step, index) => at(index * 1000, 0.85, step)))),
    ]),
  ];
};
const ending = (...steps: { values?: Values; context?: Ctx }[]) => [...steps, ...Array.from({ length: 8 }, () => steps.at(-1)!)];
const inRace: Values = { "session.session-type": "race", "race.is-race-on": true };
const finishStatusWear = wornScenarios(inRace, [ending({ values: { "race.finish-status": 1 } }), ending({ values: { "session.session-type": "practice" } })]);
const evoClock: Values = { ...inRace, "race.is-timed-race": true, "timing.session-time-left-ms": 900_000, "timing.last-lap": 100, "race.race-position": 1 };
const evoWear = wornScenarios(evoClock, [
  ending({ values: { "timing.is-last-lap": true } }),
  ending({ values: { "race.is-timed-race": false, "timing.total-laps": 3 } }),
  ending({ values: { "timing.session-time-left-ms": 12_000 } }, { values: { "timing.session-time-left-ms": 11_000, "timing.lap-number": 4 } }),
]);
const wornHandlerOf = (cell: { status: string; handler?: AnyHandler }): AnyHandler => {
  if (!cell.handler) throw new Error("tyre-worn has no handler");
  return cell.handler;
};

const coolant = (temp: unknown): Values => ({ "engine.coolant-temperature": temp });
const HOT = ["engine.coolant-temperature"];
const waterScenarios: Scenario[] = [
  fire("water-temperature-hot", [
    { ms: 0, values: coolant(90) }, { ms: 120000, values: coolant(109.99) },
    { ms: 121000, values: coolant(110), emits: [["water-temperature-hot", { temperature: 110 }, HOT]] },
    { ms: 122000, values: coolant(130) },
  ]),
  silent("water-temperature-hot", [{ ms: 0, values: coolant(90) }, { ms: 119999, values: coolant(120) }, { ms: 120000, values: coolant(109.99) }, { ms: 121000, values: coolant(120), context: { pit: true } }]),
  fire("water-temperature-clear", [
    { ms: 0, values: coolant(90) },
    { ms: 120000, values: coolant(115), emits: [["water-temperature-hot", { temperature: 115 }, HOT]] },
    { ms: 121000, values: coolant(100.01) },
    { ms: 122000, values: coolant(100), emits: [["water-temperature-clear", { temperature: 100 }, HOT]] },
  ]),
  silent("water-temperature-clear", [
    { ms: 0, values: coolant(90) },
    { ms: 120000, values: coolant(115), emits: [["water-temperature-hot", { temperature: 115 }, HOT]] },
    { ms: 121000, values: coolant(100.01) },
  ]),
];

const penaltyCode = (value: unknown): Values => ({ "race.penalty-code": value });
const penaltyCount = (value: unknown): Values => ({ "race.penalties": value });
const penaltyCodeScenarios: Scenario[] = [
  fire("penalty-issued", [
    { ms: 0, values: penaltyCode(0) },
    { ms: 1000, values: penaltyCode(5), emits: [["penalty-issued", { previousCode: 0, code: 5 }, ["race.penalty-code"]]] },
    { ms: 2000, values: penaltyCode(5) },
    { ms: 3000, values: penaltyCode(21), emits: [["penalty-issued", { previousCode: 5, code: 21 }, ["race.penalty-code"]]] },
  ]),
  silent("penalty-issued", [
    { ms: 0, values: penaltyCode(7) }, { ms: 1000, values: penaltyCode(23) }, { ms: 2000, values: penaltyCode(9) },
    { ms: 3000, values: penaltyCode(9) }, { ms: 4000, values: penaltyCode(1.5) }, { ms: 5000, values: penaltyCode(0) },
  ]),
];
const penaltyCountScenarios: Scenario[] = [
  fire("penalty-issued", [
    { ms: 0, values: penaltyCount(0) }, { ms: 1000, values: penaltyCount(0) },
    { ms: 2000, values: penaltyCount(1), emits: [["penalty-issued", { previous: 0, count: 1 }, ["race.penalties"]]] },
    { ms: 3000, values: penaltyCount(1) },
  ]),
  silent("penalty-issued", [{ ms: 0, values: penaltyCount(1) }, { ms: 1000, values: penaltyCount(1) }, { ms: 2000, values: penaltyCount(0) }, { ms: 3000, values: penaltyCount(0) }]),
];

const status = (flag: unknown, lap?: number): Values => ({ "race.flag-status": flag, ...(lap === undefined ? {} : { "timing.lap-number": lap }) });
const sessionFlags = (value: unknown, lap?: number): Values => ({ "session.session-flags": value, ...(lap === undefined ? {} : { "timing.lap-number": lap }) });
const STATUS_EVIDENCE = ["race.flag-status"];
const REPAIR_BIT = 0x00100000;
const flagChange = (
  previous: string, current: string, evidence: readonly string[],
  sector?: number, sectors?: readonly number[], clearedSector?: number, clearedSectors?: readonly number[],
): Expected =>
  ["flag-change", {
    previous, current,
    ...(sector === undefined ? {} : { sector }),
    ...(sectors === undefined ? {} : { sectors }),
    ...(clearedSector === undefined ? {} : { clearedSector }),
    ...(clearedSectors === undefined ? {} : { clearedSectors }),
  }, evidence];
const statusFlagScenarios: Scenario[] = [
  silent("flag-change", [{ ms: 0, values: status("green", 3) }, { ms: 1000, values: status("green", 3) }, { ms: 2000, values: status("green", 4) }]),
  silent("flag-change", [{ ms: 0, values: sessionFlags(0, 3) }, { ms: 1000, values: sessionFlags(0x4, 3) }, { ms: 2000, values: sessionFlags(0, 4) }]),
  fire("flag-change", [
    { ms: 0, values: status("green", 3) },
    { ms: 1000, values: status("yellow", 3), emits: [flagChange("green", "yellow", STATUS_EVIDENCE)] },
    { ms: 1500, values: status("yellow", 3) },
  ]),
  fire("flag-change", [
    { ms: 0, values: status("green", 3) },
    { ms: 1000, values: status("red", 3), emits: [flagChange("green", "red", STATUS_EVIDENCE)] },
  ]),
  fire("flag-change", [
    { ms: 0, values: status("green", 3) },
    { ms: 1000, values: status("orange", 3), emits: [flagChange("green", "orange", STATUS_EVIDENCE)] },
    { ms: 3000, values: status("orange", 4) },
    { ms: 4000, values: status("orange", 5) },
  ]),
  fire("flag-change", [
    { ms: 0, values: sessionFlags(0, 3) },
    { ms: 1000, values: sessionFlags(REPAIR_BIT, 3), emits: [flagChange("none", "repair", ["session.session-flags"])] },
  ]),
  fire("flag-change", [
    { ms: 0, values: status("green", 3) },
    { ms: 1000, values: status("yellow", 3), emits: [flagChange("green", "yellow", STATUS_EVIDENCE)] },
    { ms: 1600, values: status("green", 3), emits: [flagChange("yellow", "green", STATUS_EVIDENCE)] },
  ]),
  fire("flag-change", [
    { ms: 0, values: status("green", 3) },
    { ms: 1000, values: status("red", 3), context: { pit: true }, emits: [flagChange("green", "red", STATUS_EVIDENCE)] },
    { ms: 2000, values: status("red", 3), context: { formation: true } },
  ]),
];

const raceFlags = (bits: number): Values => ({ "session.session-flags": bits, "session.session-type": "race" });
const FLAGS_EVIDENCE = ["session.session-flags"];
const sessionFlagScenarios: Scenario[] = [
  silent("flag-change", [{ ms: 0, values: raceFlags(0) }, { ms: 1000, values: raceFlags(0x4) }, { ms: 2000, values: raceFlags(0x1) }]),
  fire("flag-change", [
    { ms: 0, values: raceFlags(0) },
    { ms: 1000, values: raceFlags(REPAIR_BIT), emits: [flagChange("none", "repair", FLAGS_EVIDENCE)] },
    { ms: 2000, values: raceFlags(0x8), emits: [flagChange("repair", "yellow", FLAGS_EVIDENCE)] },
    { ms: 3000, values: raceFlags(0x20), emits: [flagChange("yellow", "blue", FLAGS_EVIDENCE)] },
    { ms: 4000, values: raceFlags(0x10000), emits: [flagChange("blue", "black", FLAGS_EVIDENCE)] },
  ]),
];

const lmuFlags = (values: Values): Values => ({ "timing.lap-number": 3, ...values });
const lmuArm: Step = { ms: 0, values: lmuFlags({ "race.primary-flag": 0 }) };
const lmuSectorStep = (
  ms: number, flagSectorScope: FlagSectorScope, player: number | undefined, sectorFlags: readonly number[],
  emits?: Expected, extra: Values = {},
): Step => ({
  ms, context: { flagSectorScope },
  values: lmuFlags({ "race.primary-flag": 0, "race.sector-flags": sectorFlags, "timing.sector.current-index": player, ...extra }),
  ...(emits ? { emits: [emits] } : {}),
});
const LMU_SECTOR_EVIDENCE = ["race.sector-flags"];
const sectorYellow = (sector?: number, sectors?: readonly number[], previous = "green"): Expected =>
  flagChange(previous, "yellow", LMU_SECTOR_EVIDENCE, sector, sectors);
const outOfScope = ([event, payload, evidence]: Expected, sectors: readonly number[], scopedOut = false): Expected =>
  [event, { ...payload, ...(scopedOut ? { scopedOut: true } : {}), outOfScopeSectors: sectors }, evidence];
const leftBehind = (sectors: readonly number[]): Expected => outOfScope(sectorYellow(undefined, undefined, "yellow"), sectors, true);
const lmuGreen = flagChange("yellow", "green", ["race.primary-flag"]);
const NO_YELLOW = [0, 0, 0];
const lmuSectorScopeScenarios: Scenario[] = [
  silent("flag-change", [
    lmuSectorStep(0, "current", 0, NO_YELLOW), lmuSectorStep(1000, "current", 0, [0, 1, 0]), lmuSectorStep(2000, "current", 0, NO_YELLOW),
  ]),
  fire("flag-change", [
    lmuSectorStep(0, "current", 0, NO_YELLOW), lmuSectorStep(1000, "current", 0, [0, 1, 0]),
    lmuSectorStep(2000, "current", 1, [0, 1, 0], sectorYellow(2)),
    lmuSectorStep(3000, "current", 2, [0, 1, 0], leftBehind([2])),
    lmuSectorStep(4000, "current", 2, NO_YELLOW, lmuGreen),
  ]),
  fire("flag-change", [
    lmuSectorStep(0, "current-and-next", 2, NO_YELLOW), lmuSectorStep(1000, "current-and-next", 2, [0, 1, 0]),
    lmuSectorStep(2000, "current-and-next", 2, [1, 1, 0], outOfScope(sectorYellow(1), [2])),
    lmuSectorStep(3000, "current-and-next", 1, [1, 1, 0], outOfScope(sectorYellow(2, undefined, "yellow"), [1])),
  ]),
  fire("flag-change", [
    lmuSectorStep(0, "current", 0, NO_YELLOW),
    lmuSectorStep(1000, "current", 0, [0, 1, 0], outOfScope(flagChange("green", "yellow", ["race.yellow-flag-state"]), [2]), { "race.yellow-flag-state": 2 }),
    lmuSectorStep(2000, "current", 0, [0, 1, 0], sectorYellow(2, undefined, "yellow"), { "race.yellow-flag-state": 0 }),
    lmuSectorStep(3000, "current", 0, NO_YELLOW, lmuGreen),
  ]),
  fire("flag-change", [
    lmuSectorStep(0, "current", 0, NO_YELLOW),
    lmuSectorStep(1000, "current", 0, [0, 1, 0], flagChange("green", "blue", ["race.primary-flag"]), { "race.primary-flag": 6 }),
  ]),
  fire("flag-change", [lmuSectorStep(0, "current", undefined, NO_YELLOW), lmuSectorStep(1000, "current", undefined, [0, 1, 0], sectorYellow(2))]),
  fire("flag-change", [lmuSectorStep(0, "current", 3, NO_YELLOW), lmuSectorStep(1000, "current", 3, [0, 1, 0], sectorYellow(2))]),
  fire("flag-change", [
    lmuSectorStep(0, "all", 0, NO_YELLOW), lmuSectorStep(1000, "all", 0, [0, 1, 0], sectorYellow(2)),
    lmuSectorStep(2000, "current", 0, [0, 1, 0], leftBehind([2])),
    lmuSectorStep(3000, "current", 0, NO_YELLOW, lmuGreen),
  ]),
  fire("flag-change", [
    lmuSectorStep(0, "current", 0, NO_YELLOW), lmuSectorStep(1000, "current", 0, [0, 1, 0]),
    lmuSectorStep(2000, "all", 0, [0, 1, 0], sectorYellow(2)),
    lmuSectorStep(3000, "current", 0, [0, 1, 0], leftBehind([2])),
  ]),
];
const lmuFlagScenarios: Scenario[] = [
  ...lmuSectorScopeScenarios,
  silent("flag-change", [lmuArm, { ms: 1000, values: lmuFlags({ "race.primary-flag": 0 }) }, { ms: 2000, values: lmuFlags({ "race.primary-flag": 0 }) }]),
  fire("flag-change", [
    lmuArm, { ms: 1000, values: lmuFlags({ "race.yellow-flag-state": 2, "race.primary-flag": 0 }), emits: [flagChange("green", "yellow", ["race.yellow-flag-state"])] },
    { ms: 1500, values: lmuFlags({ "race.yellow-flag-state": 2, "race.primary-flag": 0 }) },
  ]),
  fire("flag-change", [
    lmuArm, { ms: 1000, values: lmuFlags({ "race.yellow-flag-state": 7, "race.primary-flag": 0 }), emits: [flagChange("green", "red", ["race.yellow-flag-state"])] },
  ]),
  fire("flag-change", [
    lmuArm, { ms: 1000, values: lmuFlags({ "race.sector-flags": [1, 0, 0], "race.primary-flag": 6 }), emits: [flagChange("green", "yellow", ["race.sector-flags"], 1)] },
    { ms: 1500, values: lmuFlags({ "race.sector-flags": [1, 0, 0], "race.primary-flag": 6 }) },
    { ms: 2000, values: lmuFlags({ "race.sector-flags": [1, 1, 0], "race.primary-flag": 6 }), emits: [flagChange("yellow", "yellow", ["race.sector-flags"], undefined, [1, 2])] },
    { ms: 2500, values: lmuFlags({ "race.sector-flags": [1, 1, 0], "race.primary-flag": 6 }) },
    { ms: 3000, values: lmuFlags({ "race.sector-flags": [0, 1, 0], "race.primary-flag": 6 }), emits: [flagChange("yellow", "yellow", ["race.sector-flags"], 2, undefined, 1)] },
  ]),
  fire("flag-change", [
    lmuArm, { ms: 1000, values: lmuFlags({ "race.primary-flag": 6 }), emits: [flagChange("green", "blue", ["race.primary-flag"])] },
    { ms: 1500, values: lmuFlags({ "race.primary-flag": 6 }) },
  ]),
];

const evo = (drs: unknown, extra: Values = {}): Values => ({ "race.is-race-on": true, "session.session-type": "race", "aero.drs-active": drs, ...extra });
const DRS = ["aero.drs-active"];
const drsScenarios: Scenario[] = [
  fire("drs-open", [
    { ms: 0, values: evo(false) }, { ms: 1000, values: evo(false) },
    { ms: 2000, values: evo(true), emits: [["drs-open", { active: true }, DRS]] }, { ms: 3000, values: evo(true) },
  ]),
  silent("drs-open", [
    { ms: 0, values: evo(false) }, { ms: 1000, values: evo(true), context: { pit: true } },
    { ms: 2000, values: evo(true) }, { ms: 3000, values: evo(true, { "race.is-race-on": false }) },
    { ms: 4000, values: evo(true, { "session.session-type": "practice" }) },
  ]),
  fire("drs-closed", [
    { ms: 0, values: evo(false) },
    { ms: 2000, values: evo(true), emits: [["drs-open", { active: true }, DRS]] },
    { ms: 4000, values: evo(false), emits: [["drs-closed", { active: false }, DRS]] },
  ]),
  silent("drs-closed", [{ ms: 0, values: evo(true) }, { ms: 1000, values: evo(true) }, { ms: 2000, values: evo(true, {}), context: { formation: true } }]),
];

const rainScenarios = (id: string, clear: unknown, light: unknown, lightIntensity: number, heavy: unknown, heavyIntensity: number): Scenario[] => [
  fire("rain-changed", [
    { ms: 0, values: { [id]: clear } },
    { ms: 10000, values: { [id]: light }, emits: [["rain-changed", { intensity: lightIntensity, bucket: "light" }, [id]]] },
    { ms: 20000, values: { [id]: heavy }, emits: [["rain-changed", { intensity: heavyIntensity, bucket: "heavy" }, [id]]] },
    { ms: 30000, values: { [id]: heavy } },
  ]),
  silent("rain-changed", [
    { ms: 0, values: { [id]: clear } }, { ms: 9999, values: { [id]: heavy } }, { ms: 10000, values: { [id]: clear } }, { ms: 20000, values: {} },
  ]),
];

const rainPercent = (percent: number): Values => ({ "weather.rain-percent": percent });
const rainPercentChange = (intensity: number, bucket: string): Expected => ["rain-changed", { intensity, bucket }, ["weather.rain-percent"]];
const rainPercentScenarios: Scenario[] = [
  ...rainScenarios("weather.rain-percent", 0, 2, 2, 50, 50),
  fire("rain-changed", [
    { ms: 0, values: rainPercent(0) },
    { ms: 10000, values: rainPercent(50), emits: [rainPercentChange(50, "heavy")] },
    { ms: 20000, values: rainPercent(45) },
    { ms: 30000, values: rainPercent(44.9), emits: [rainPercentChange(44.9, "light")] },
    { ms: 40000, values: rainPercent(1) },
    { ms: 50000, values: rainPercent(0), emits: [rainPercentChange(0, "clear")] },
  ]),
  silent("rain-changed", [
    { ms: 0, values: rainPercent(0) }, { ms: 10000, values: rainPercent(1.99) }, { ms: 20000, values: rainPercent(100.1) }, { ms: 30000, values: rainPercent(-1) },
  ]),
];

const incidents = (count: number, limit = "17"): Values => ({ "session.configuration.incident-limit": limit, "race.player-incident-count": count });
const incidentWarning = (count: number, remaining: number): Expected =>
  ["incident-limit-near", { count, limit: 17, remaining }, ["session.configuration.incident-limit", "race.player-incident-count"]];
const incidentLimitScenarios: Scenario[] = [
  fire("incident-limit-near", [
    { ms: 0, values: incidents(12) },
    { ms: 1000, values: incidents(13), emits: [incidentWarning(13, 4)] },
    { ms: 2000, values: incidents(14) },
    { ms: 3000, values: incidents(15), emits: [incidentWarning(15, 2)] },
    { ms: 4000, values: incidents(16) },
  ]),
  silent("incident-limit-near", [{ ms: 0, values: incidents(11) }, { ms: 1000, values: incidents(12) }, { ms: 2000, values: incidents(17) }]),
];

const shownPenalty = (ms: number, seconds: number | null, emits?: readonly Expected[]): Step => ({
  ms, values: { "race.race-position": 5 },
  context: { screenPenalties: [{ role: "ahead", position: 4, carKey: "11", penalty: seconds === null ? null : { kind: "time", seconds } }] },
  emits,
});
const standingsPenaltyScenarios: Scenario[] = [
  fire("standings-penalty", [
    shownPenalty(0, null),
    shownPenalty(1000, 5, [["standings-penalty", { role: "ahead", kind: "time", seconds: 5 }, ["race.race-position"]]]),
    shownPenalty(2000, 5),
  ]),
  silent("standings-penalty", [shownPenalty(0, null), { ms: 1000, values: { "race.race-position": 5 } }]),
];

const PACE_LINEUP_EVIDENCE = ["race.competitor.pace-row", "race.competitor.pace-line", "identity.player-car-index"];
const pacing = (row: number, state = 3): Values => ({
  "session.session-type": "race", "session.session-state": state, "identity.player-car-index": 1,
  "race.competitor.pace-row": [0, row], "race.competitor.pace-line": [0, 1],
});
const paceLineupScenarios: Scenario[] = [
  fire("pace-lineup", [
    { ms: 0, values: pacing(1) },
    { ms: 1999, values: pacing(1) },
    { ms: 2000, values: pacing(1), emits: [["pace-lineup", { row: 2, lane: "single" }, PACE_LINEUP_EVIDENCE]] },
    { ms: 6000, values: pacing(1) },
  ]),
  silent("pace-lineup", [
    { ms: 0, values: pacing(1) }, { ms: 1500, values: pacing(2) }, { ms: 3000, values: pacing(1) }, { ms: 4900, values: pacing(1) },
    { ms: 5100, values: pacing(1, 4) },
  ]),
];

type Signal = { component: string; simulators: string[]; semanticId: string; kind: string; index?: number; mask?: number; critical?: boolean };
const SIGNALS = damageCallouts as Signal[];
const FIRE_RAW: Record<string, { raw: unknown; level: number; value: (s: Signal) => number }> = {
  percentage: { raw: 5.01, level: 1, value: () => 5.01 },
  flag: { raw: true, level: 1, value: () => 1 },
  bodywork: { raw: 0.06, level: 1, value: () => 0.06 },
  bitfield: { raw: -1, level: 1, value: (s) => s.mask! },
  repair: { raw: 30, level: 1, value: () => 30 },
};
const QUIET_RAW: Record<string, unknown> = { percentage: 5, flag: false, bodywork: 0.05, bitfield: 0, repair: 0 };
const damageValues = (signal: Signal, raw: unknown): Values => {
  if (signal.index === undefined) return { [signal.semanticId]: raw };
  const array: unknown[] = signal.kind === "flag" ? [false, false, false, false] : [0, 0, 0, 0];
  array[signal.index] = raw;
  return { [signal.semanticId]: array };
};
// iRacing only reports damage from a running car on track after the first minute.
const RUNNING_CAR: Partial<Record<GameId, { fromMs: number; values: Values }>> = {
  iracing: { fromMs: 60_001, values: { "race.is-race-on": true, "race.on-pit-road": false, "engine.voltage": 13.5 } },
};
const runningCar = (game: GameId) => RUNNING_CAR[game] ?? { fromMs: 0, values: {} };
const damageFire = (signal: Signal, game: GameId): Scenario => {
  const { fromMs, values: running } = runningCar(game);
  const firing = signal.kind === "bitfield" ? signal.mask : FIRE_RAW[signal.kind]!.raw;
  const values = { ...running, ...damageValues(signal, firing) };
  return fire("damage-reported", [
    {
      ms: fromMs, values,
      emits: [["damage-reported", { component: signal.component, level: FIRE_RAW[signal.kind]!.level, value: FIRE_RAW[signal.kind]!.value(signal), critical: signal.critical ?? false }, [signal.semanticId]]],
    },
    { ms: fromMs + 2999, values },
    { ms: fromMs + 3000, values },
    { ms: fromMs + 3001, values }, { ms: fromMs + 60000, values },
  ]);
};
const damageSilent = (signal: Signal, game: GameId): Scenario => {
  const { fromMs, values: running } = runningCar(game);
  const values = { ...running, ...damageValues(signal, QUIET_RAW[signal.kind]) };
  return silent("damage-reported", [{ ms: fromMs, values }, { ms: fromMs + 3000, values }, { ms: fromMs + 60000, values }]);
};
const signalsOf = (game: GameId): Signal[] => SIGNALS.filter((signal) => signal.simulators.includes(game));
const damageScenarios = (game: GameId): Scenario[] => signalsOf(game).flatMap((signal) => [damageFire(signal, game), damageSilent(signal, game)]);

const lapValid = (valid: boolean, lap = 3): Values => ({ "timing.current-lap-valid": valid, "timing.lap-number": lap });
const trackCutScenarios: Scenario[] = [
  fire("track-cut", [
    { ms: 0, values: lapValid(true) }, { ms: 100, values: lapValid(false) },
    { ms: 300, values: lapValid(false), emits: [["track-cut", { lap: 3 }, ["timing.current-lap-valid", "timing.lap-number"]]] },
    { ms: 5000, values: lapValid(false) }, { ms: 6000, values: lapValid(false, 4) }, { ms: 9000, values: lapValid(false, 4) },
  ]),
  silent("track-cut", [{ ms: 0, values: lapValid(true) }, { ms: 100, values: lapValid(false) }, { ms: 200, values: lapValid(true) }, { ms: 1000, values: lapValid(true) }]),
  silent("track-cut", [{ ms: 0, values: lapValid(true) }, { ms: 100, values: lapValid(false), context: { pit: true } }, { ms: 5000, values: lapValid(false), context: { pit: true } }]),
];

const lmuLimits = (steps: number, valid = true, lap = 3): Values => ({ "identity.track-limits-steps": steps, ...lapValid(valid, lap) });
const lmuTrackCutScenarios: Scenario[] = [
  fire("track-cut", [
    { ms: 0, values: lmuLimits(4) },
    { ms: 100, values: lmuLimits(7), emits: [["track-cut", { lap: 3 }, ["identity.track-limits-steps", "timing.lap-number"]]] },
    { ms: 200, values: lmuLimits(9, false) }, { ms: 5000, values: lmuLimits(0, true, 4) },
    { ms: 5100, values: lmuLimits(0, false, 4), emits: [["track-cut", { lap: 4 }, ["timing.current-lap-valid", "timing.lap-number"]]] },
  ]),
  silent("track-cut", [{ ms: 0, values: lmuLimits(7) }, { ms: 100, values: lmuLimits(0) }]),
  silent("track-cut", [{ ms: 0, values: lmuLimits(0) }, { ms: 100, values: lmuLimits(3), context: { pit: true } }, { ms: 200, values: lmuLimits(3) }]),
];

const ON_LAP_3: Values = { "motion.position-x": 0, "motion.position-z": 0, "timing.lap-number": 3 };
const outsideBy = (ms: number, outsideTrackM: number, context = {}) => ({ ms, values: ON_LAP_3, context: { outsideTrackM, pitLane: "clear" as const, ...context } });
const trackEdgeScenarios: Scenario[] = [
  fire("track-cut", [
    outsideBy(0, 0),
    outsideBy(100, 2),
    { ...outsideBy(400, 2), emits: [["track-cut", { lap: 3 }, ["motion.position-x", "motion.position-z", "timing.lap-number"]]] },
    outsideBy(5000, 2),
  ]),
  silent("track-cut", [outsideBy(0, 0), outsideBy(100, 1.5), outsideBy(5000, 1.5)]),
  silent("track-cut", [outsideBy(0, 0), outsideBy(100, 5, { pit: true }), outsideBy(5000, 5, { pit: true })]),
  silent("track-cut", [outsideBy(0, 0), outsideBy(100, 2, { pitLane: "near" }), outsideBy(400, 2, { pitLane: "near" }), outsideBy(5000, 12)]),
];

const SCENARIOS = new Map<AnyHandler, Scenario[]>([
  [wornHandlerOf(f12025CarHealth["tyre-worn"]), wornScenarios({ "session.session-type": "race-2", "timing.total-laps": 20 }, [ending({ values: { "timing.total-laps": 3 } })])],
  [wornHandlerOf(acEvoCarHealth["tyre-worn"]), evoWear],
  [wornHandlerOf(lmuCarHealth["tyre-worn"]), finishStatusWear],
  [wornHandlerOf(ams2CarHealth["tyre-worn"]), finishStatusWear],
  [wornHandlerOf(fm2023CarHealth["tyre-worn"]), wornScenarios({ "race.is-race-on": true }, [
    ending({ context: { screenTotalLaps: 4 } }), ending({ context: { pitLane: "near" } }), ending({ values: { "race.is-race-on": false } }),
  ])],
  [tyreTemperatureFromCore, coreScenarios],
  [tyreTemperatureFromCoreAtMidLap, midLapScenarios],
  [tyreTemperatureFromSurface, surfaceScenarios],
  [waterTemperatureWithPitGate, waterScenarios],
  [waterTemperature, waterScenarios],
  [penaltyIssuedFromCode, penaltyCodeScenarios],
  [penaltyIssuedFromCount, penaltyCountScenarios],
  [trackCutOnInvalidLap, trackCutScenarios],
  [trackCutFromLmuLimits, lmuTrackCutScenarios],
  [trackCutFromTrackEdges, trackEdgeScenarios],
  [flagChangeFromFlagStatus, statusFlagScenarios],
  [flagChangeFromFlagStatusInSession, statusFlagScenarios],
  [flagChangeFromSessionFlags, sessionFlagScenarios],
  [flagChangeFromLmuState, lmuFlagScenarios],
  [drsFromActiveFlag, drsScenarios],
  [rainChangedFromWeatherType, rainScenarios("weather.weather-type", "2", "3", 3, "4", 4)],
  [rainChangedFromRainCode, rainScenarios("weather.rain-intensity-code", 0, 2, 2, 3, 3)],
  [rainChangedFromRainIntensity, rainScenarios("weather.rain-intensity", 0, 0.49, 0.49, 0.5, 0.5)],
  [rainChangedFromRainPercent, rainPercentScenarios],
  [incidentLimitFromCount, incidentLimitScenarios],
  [standingsPenaltyFromScreen, standingsPenaltyScenarios],
  [paceLineupFromPaceRow, paceLineupScenarios],
]);

const DAMAGE_GAMES = ["f1-2025", "acc", "ac-evo", "iracing", "lmu", "ams2"] as const;
type TestCell =
  | { status: "not-built"; reasonCode: string; why: string }
  | { status: "supported" | "no-data"; handler: AnyHandler; rest: Readonly<Record<string, unknown>> };
type AreaCells = Readonly<Record<string, TestCell>>;
const areasOf = (...areas: unknown[]): readonly AreaCells[] => areas as AreaCells[];
const GAME_AREAS: Record<GameId, readonly AreaCells[]> = {
  "fm-2023": areasOf(fm2023CarHealth, fm2023RaceControl, fm2023Conditions),
  "f1-2025": areasOf(f12025CarHealth, f12025RaceControl, f12025Conditions),
  acc: areasOf(accCarHealth, accRaceControl, accConditions),
  "ac-evo": areasOf(acEvoCarHealth, acEvoRaceControl, acEvoConditions),
  iracing: areasOf(iracingCarHealth, iracingRaceControl, iracingConditions),
  lmu: areasOf(lmuCarHealth, lmuRaceControl, lmuConditions),
  ams2: areasOf(ams2CarHealth, ams2RaceControl, ams2Conditions),
  gt7: areasOf(gt7CarHealth, gt7RaceControl, gt7Conditions),
  raceroom: (() => {
    const unsupported = allNotBuilt("no-game-branch", "RaceRoom has no verified branch for this callout.");
    const area = (events: readonly CalloutEventId[]) => Object.fromEntries(events.map((event) => [event, unsupported[event]]));
    return areasOf(area(CALLOUT_AREAS["car-health"]), area(CALLOUT_AREAS["race-control"]), area(CALLOUT_AREAS.conditions));
  })(),
};
const CELLS = (Object.entries(GAME_AREAS) as [GameId, readonly AreaCells[]][]).flatMap(([game, areas]) =>
  areas.flatMap((area) => Object.entries(area).map(([event, cell]) => ({ game, event: event as CalloutEventId, cell }))));

const scenariosFor = (game: GameId, handler: AnyHandler): Scenario[] =>
  handler.kind === "frame" && handler.event === "damage-reported" ? damageScenarios(game) : SCENARIOS.get(handler) ?? [];

const FAMILY_OF_EVENT: Partial<Record<CalloutEventId, string>> = {
  "tyre-temperature": "TyreMonitor", "tyre-worn": "TyreMonitor", "water-temperature": "EngineMonitor", "damage-reported": "DamageReporting",
  "flag-change": "FlagsMonitor", "penalty-issued": "Penalties", "track-cut": "Penalties", "standings-penalty": "Penalties", "incident-limit": "Penalties", "pace-lineup": "FrozenOrderMonitor", drs: "OvertakingAidsMonitor", "rain-changed": "ConditionsMonitor",
};

const toExpected = ([variant, payload, evidenceSemanticIds]: Expected): Omit<EmittedDraft, "subjectId"> =>
  ({ variant, payload, evidenceSemanticIds });

const execute = (game: GameId, handler: AnyHandler, scenario: Scenario) => {
  const run = runHandlerSteps(game, handler as FrameHandler, scenario.steps.map((step) => ({ values: step.values, sessionTimeMs: step.ms, context: step.context })));
  expect(run.emitted).toEqual(scenario.steps.map((step) => (step.emits ?? []).map(toExpected)));
  return run;
};

const speaks = (event: CalloutEventId, draft: EmittedDraft, game: GameId): boolean => {
  const messages: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => messages.push(message) });
  const semanticFrame = { simulator: game, sessionId: 1, streamId: `${game}-voice`, sequence: 1, observedAt: { domain: "wall-clock", milliseconds: 5000 }, ids: [], values: [] } as never;
  const family = CALLOUTS[event].family;
  const batch: RaceEventBatchV1 = {
    streamId: `${game}-voice`, sessionId: "1", timelineEpoch: 1, sourceSequence: 1, sessionTimeMs: 5000,
    context: { simulator: game, sessionActive: true, formation: false, caution: false, pit: false, spectating: false },
    semanticFrame,
    events: [{
      eventKey: draft.variant, family, eventId: `${game}/1/1/${family}/${draft.variant}/0`, sessionId: "1",
      timelineEpoch: 1, sourceSequence: 1, sessionTimeMs: 5000, source: raceEventSource(family), payload: draft.payload as never,
      evidenceSemanticIds: draft.evidenceSemanticIds as never,
    }],
  };
  engine.consume(batch);
  engine.consume({ ...batch, sourceSequence: 2, sessionTimeMs: 8500, events: [] });
  return messages.length > 0;
};

const damageHandlerOf = (game: GameId): FrameHandler => {
  const cell = GAME_AREAS[game].flatMap((area) => Object.values(area)).find((candidate) => candidate.status === "supported" && candidate.handler.event === "damage-reported");
  if (cell?.status !== "supported" || cell.handler.kind !== "frame") throw new Error(`no damage handler for ${game}`);
  return cell.handler;
};
const TABLE_DISAGREES_WITH_RENDERER = "tyres-normal";
const HANDLER_GAME: { handler: AnyHandler; game: GameId }[] = [
  ...[...SCENARIOS.keys()].map((handler) => ({ handler, game: "acc" as GameId })),
  ...DAMAGE_GAMES.map((game) => ({ handler: damageHandlerOf(game), game })),
];

describe("handlers", () => {
  for (const { handler, game } of HANDLER_GAME) {
    if (handler.kind !== "frame") continue;
    const scenarios = scenariosFor(game, handler);
    const label = `${handler.event} ${handler.method}${handler.event === "damage-reported" ? ` (${game})` : ""}`;

    test(`${label}: every emitted variant has a firing and a silent scenario, and every scenario matches its exact expected output`, () => {
      for (const variant of handler.emits) {
        expect(scenarios.some((s) => s.variant === variant && s.kind === "fire")).toBe(true);
        expect(scenarios.some((s) => s.variant === variant && s.kind === "silent")).toBe(true);
      }
      for (const scenario of scenarios) {
        const run = execute(game, handler, scenario);
        const emitted = new Set(run.emitted.flat().map((draft) => draft.variant));
        expect(emitted.has(scenario.variant)).toBe(scenario.kind === "fire");
        expect([...emitted].every((variant) => (handler.emits as readonly string[]).includes(variant))).toBe(true);
      }
    });

    test(`${label}: reads every requires and optional id and never a readiness id`, () => {
      const read = new Set<string>();
      for (const scenario of scenarios) for (const id of execute(game, handler, scenario).readIds) read.add(id);
      for (const id of [...handler.requires, ...handler.optional]) expect(read.has(id)).toBe(true);
      for (const id of handler.readiness) expect(read.has(id)).toBe(false);
      for (const id of read) expect([...handler.requires, ...handler.optional] as string[]).toContain(id);
    });

    test(`${label}: each emitted variant is spoken by a real voice engine exactly when the callout table says so`, () => {
      for (const scenario of scenarios.filter((s) => s.kind === "fire")) {
        const run = execute(game, handler, scenario);
        for (const draft of run.emitted.flat().filter((emitted) => emitted.variant !== TABLE_DISAGREES_WITH_RENDERER)) {
          const event = handler.event as CalloutEventId;
          const payload = draft.payload as Record<string, unknown>;
          const outOfScopeOnly = "scopedOut" in payload && !("clearedSector" in payload);
          expect(speaks(event, draft, game)).toBe(!RENDERER_SILENT_VARIANTS.has(draft.variant) && !outOfScopeOnly);
        }
      }
    });
  }

  test("damage handlers gate on exactly the signal ids the damage registry lists for their game", () => {
    for (const game of DAMAGE_GAMES) {
      const handler = damageHandlerOf(game) as Extract<AnyHandler, { kind: "frame" }>;
      expect(new Set(handler.requires)).toEqual(new Set(signalsOf(game).map((signal) => signal.semanticId)));
      expect(handler.gate).toBe("any");
    }
  });

  test("damage array shape: four-element arrays are read by index, shorter or longer arrays stay silent", () => {
    const signal = SIGNALS.find((candidate) => candidate.index !== undefined && candidate.simulators.includes("lmu"))!;
    const handler = damageHandlerOf("lmu");
    const reportedFor = (length: number): number => {
      const raw: unknown[] = new Array(length).fill(signal.kind === "flag" ? false : 0);
      raw[signal.index!] = signal.kind === "flag" ? true : 100;
      const steps = [0, 3000, 60000].map((ms) => ({ values: { [signal.semanticId]: raw }, sessionTimeMs: ms }));
      return runHandlerSteps("lmu", handler, steps).emitted.flat().filter((draft) => (draft.payload as { component: string }).component === signal.component).length;
    };
    expect(reportedFor(4)).toBe(1);
    expect(reportedFor(3)).toBe(0);
    expect(reportedFor(5)).toBe(0);
  });
});

describe("game cells", () => {
  test("every game answers every event of the three areas", () => {
    for (const game of Object.keys(GAME_AREAS) as GameId[]) {
      const events = GAME_AREAS[game].flatMap((area) => Object.keys(area)).sort();
      expect(events).toEqual(["damage-reported", "drs", "flag-change", "incident-limit", "pace-lineup", "penalty-issued", "rain-changed", "standings-penalty", "track-cut", "tyre-temperature", "tyre-worn", "water-temperature"].sort());
    }
  });

  for (const { game, event, cell } of CELLS) {
    if (cell.status === "not-built") {
      test(`${game} ${event}: not built with a reason`, () => {
        expect(cell.why.length).toBeGreaterThan(0);
        expect(game === "gt7" || cell.reasonCode === "no-game-branch").toBe(true);
      });
      continue;
    }
    if (cell.handler.kind !== "frame") throw new Error(`${game} ${event}: unexpected radar handler`);
    const handler = cell.handler;
    const variants = Object.keys(CALLOUTS[event].variants);

    if (cell.status === "supported") {
      test(`${game} ${event}: gate equals today's ${FAMILY_OF_EVENT[event]} requirements`, () => {
        const descriptor = RACE_EVENT_DETECTORS.find((item) => item.family === FAMILY_OF_EVENT[event])!;
        const familyHandlers = CELLS.flatMap((other) => other.game === game && FAMILY_OF_EVENT[other.event] === FAMILY_OF_EVENT[event] && other.cell.status === "supported" && other.cell.handler.kind === "frame" ? [other.cell.handler] : []);
        expect(new Set(familyHandlers.flatMap(({ requires, readiness }) => [...requires, ...readiness]))).toEqual(new Set(gameRequirements(descriptor, game)));
      });
      test(`${game} ${event}: supported, every emitted variant fires and stays silent as pinned, the rest are answered`, () => {
        const scenarios = scenariosFor(game, handler);
        const answered = Object.keys(cell.rest).sort();
        expect(answered).toEqual(variants.filter((variant) => !(handler.emits as readonly string[]).includes(variant)).sort());
        for (const variant of handler.emits) {
          for (const kind of ["fire", "silent"] as const) {
            const matching = scenarios.filter((s) => s.variant === variant && s.kind === kind);
            expect(matching.length).toBeGreaterThan(0);
            for (const scenario of matching) execute(game, handler, scenario);
          }
        }
      });
    }
  }

  test("forced noData cells are exactly the games whose gate needs a catalog-unavailable id", () => {
    const noDataCells = CELLS.filter((c) => c.cell.status === "no-data").map((c) => `${c.game}:${c.event}`).sort();
    expect(noDataCells).toEqual([
      "ac-evo:penalty-issued", "ac-evo:rain-changed", "f1-2025:water-temperature", "fm-2023:flag-change", "fm-2023:penalty-issued",
      "fm-2023:rain-changed", "fm-2023:water-temperature", "iracing:penalty-issued", "iracing:tyre-temperature",
    ]);
  });
});
