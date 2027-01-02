import { describe, expect, test } from "bun:test";
import { IRSDK_FLAGS } from "@raceiq/live-engineer-core/race-events/status";
import {
  aiContext, CLASS_LAP_S, driveEngineer, fieldValues, flags, GT3, GTP, lapValues, perCar, PLAYER, samples, sessionInfo, TRACK_LENGTH_M,
  type Entrant, type SdkValues,
} from "../../support/iracing-engineer-frames";

const { white, checkered, black, disqualify, furled, debris, yellow, caution, oneLapToGreen } = IRSDK_FLAGS;

describe("A1 incident count in the AI context", () => {
  const INCIDENT_BITFIELD = 0x40;

  test("A1 reports PlayerCarMyIncidentCount while PlayerIncidents holds a bitfield", () => {
    const { packets } = driveEngineer(samples(100, 102, 1, () => ({ PlayerIncidents: INCIDENT_BITFIELD, PlayerCarMyIncidentCount: 3 })));
    expect(aiContext(packets)).toContain("Incidents at lap end: 3\n");
  });

  test("A1 a counted zero is reported as 0", () => {
    const { packets } = driveEngineer(samples(100, 102, 1, () => ({ PlayerIncidents: INCIDENT_BITFIELD, PlayerCarMyIncidentCount: 0 })));
    expect(aiContext(packets)).toContain("Incidents at lap end: 0\n");
  });

  test("A1 an absent count is not reported as 0", () => {
    const { packets } = driveEngineer(samples(100, 102, 1, () => ({ PlayerIncidents: INCIDENT_BITFIELD })));
    expect(aiContext(packets)).toContain("Incidents at lap end: unavailable\n");
  });
});

describe("A2 black flag meanings", () => {
  const SLOW_DOWN = "Slow down penalty. Give the time back.";
  const BLACK = "Black flag. Black flag.";
  for (const [name, bits, line] of [
    ["furled alone", furled, SLOW_DOWN],
    ["furled with black", furled | black, SLOW_DOWN],
    ["disqualify with furled", disqualify | furled, BLACK],
    ["plain black", black, BLACK],
  ] as const) {
    test(`A2 ${name}: "${line}"`, () => {
      const run = driveEngineer(samples(100, 115, 0.5, (at) => flags(at >= 105 ? bits : 0)));
      expect(run.textsOf("flag-change")).toEqual([line]);
    });
  }
});

describe("A3 fuel capacity", () => {
  const capacity = (fuelMaxFraction?: string) =>
    driveEngineer(samples(100, 101, 1, () => ({})), sessionInfo({ fuelMaxLitres: 100, fuelMaxFraction })).packets.at(-1)!.FuelCapacity;

  test("A3 100 L at 0.500 gives 50 L", () => {
    expect(capacity("0.500")).toBe(50);
    expect(capacity("0.500 %")).toBe(50);
  });

  test("A3 a missing fill fraction gives the full 100 L", () => {
    expect(capacity()).toBe(100);
  });
});

describe("A4 engine warnings", () => {
  const WATER_HOT = 0x1;
  const FUEL_PRESSURE = 0x2;
  const OIL_PRESSURE = 0x4;
  const STALLED = 0x8;
  const OIL_HOT = 0x40;
  const OIL_LINE = "Oil temperature is high, watch it.";
  const warning = (bits: number, gate: SdkValues = {}) =>
    driveEngineer(samples(100, 130, 0.5, (at) => ({ ...gate, EngineWarnings: at >= 105 ? bits : 0 }))).textsOf("damage-reported");

  test("A4 oil and water warnings speak on track after the first minute", () => {
    expect(warning(OIL_HOT)).toEqual([OIL_LINE]);
    expect(warning(WATER_HOT)).toEqual(["Coolant temperature is high, watch it."]);
  });

  for (const [name, gate] of [
    ["on pit road", { OnPitRoad: true }], ["off track", { IsOnTrack: false }], ["with no voltage", { Voltage: 0 }],
  ] as const) {
    test(`A4 warnings are silent ${name}`, () => {
      expect(warning(OIL_HOT | WATER_HOT | OIL_PRESSURE | STALLED, gate)).toEqual([]);
    });
  }

  test("A4 warnings are silent for the first 60 s and speak if they outlast it", () => {
    const start = (until: number) => driveEngineer(samples(0, 90, 0.5, (at) => ({ EngineWarnings: at >= 5 && at < until ? OIL_HOT : 0 })));
    expect(start(59).textsOf("damage-reported")).toEqual([]);
    const lasting = start(91);
    expect(lasting.textsOf("damage-reported")).toEqual([OIL_LINE]);
    expect(lasting.timesOf("damage-reported")[0]).toBeGreaterThan(60);
  });

  test("A4 a stalled engine hides the other warnings", () => {
    expect(warning(STALLED | WATER_HOT | FUEL_PRESSURE | OIL_PRESSURE | OIL_HOT)).toEqual(["You've stalled the engine."]);
  });

  test("A4 a warning interrupted by a pit visit is not announced as repaired, nor repeated", () => {
    const run = driveEngineer(samples(100, 160, 0.5, (at) => ({ EngineWarnings: at >= 105 ? OIL_HOT : 0, OnPitRoad: at >= 120 && at < 140 })));
    expect(run.textsOf("damage-reported")).toEqual([OIL_LINE]);
    expect(run.eventsOf("damage-reported").map(({ payload }) => payload.level)).toEqual([1, null, 1]);
  });
});

describe("A5 final lap", () => {
  const LAP_S = 100;
  const racing = (from: number, to: number, bits: (at: number) => number, extra: SdkValues = {}) =>
    driveEngineer(samples(from, to, 0.5, (at) => ({ ...lapValues(at / LAP_S), ...flags(bits(at)), PlayerCarPosition: 2, PlayerCarClassPosition: 2, ...extra })));
  const untilFinish = (whiteAt: number) => (at: number) => (at >= 2197 ? checkered : at >= whiteAt ? white : 0);

  test("A5 a player second across the line is called at their own crossing, not when the leader takes the white flag", () => {
    const run = racing(2050, 2210, untilFinish(2097));
    expect(run.textsOf("final-lap")).toEqual(["Final lap."]);
    expect(run.timesOf("final-lap")).toEqual([2100]);
  });

  test("A5 white rising mid-lap stays silent until the crossing", () => {
    expect(racing(2010, 2099.5, untilFinish(2030)).textsOf("final-lap")).toEqual([]);
    expect(racing(2010, 2150, untilFinish(2030)).timesOf("final-lap")).toEqual([2100]);
  });

  test("A5 the leader is called when the white flag follows their own crossing", () => {
    const run = racing(2050, 2150, (at) => (at >= 2100.5 ? white : 0), { PlayerCarPosition: 1, PlayerCarClassPosition: 1 });
    expect(run.timesOf("final-lap")).toEqual([2100.5]);
  });

  test("A5 a lapped car just past the line when the leader takes white still has a lap to go before its last", () => {
    const run = racing(2050, 2250, (at) => (at >= 2101 ? white : 0), { PlayerCarPosition: 9, PlayerCarClassPosition: 9 });
    expect(run.timesOf("final-lap")).toEqual([2200]);
  });

  test("A5 joining on the last lap under white makes no final-lap call", () => {
    const run = racing(2130, 2210, untilFinish(2000));
    expect(run.textsOf("final-lap")).toEqual([]);
    expect(run.textsOf("race-finished")).toHaveLength(1);
  });

  test("A5 the call is made once even when the white flag flickers or stays out another lap", () => {
    const run = racing(2050, 2310, (at) => (at < 2097 || (at >= 2120 && at < 2125) ? 0 : white));
    expect(run.timesOf("final-lap")).toEqual([2100]);
  });
});

describe("B1 class position", () => {
  test("B1 a pass in class speaks the class position while the overall position differs", () => {
    const run = driveEngineer(samples(100, 130, 0.5, (at) => ({ PlayerCarPosition: at >= 110 ? 11 : 12, PlayerCarClassPosition: at >= 110 ? 3 : 4 })));
    expect(run.textsOf("position-changed")).toEqual(["P three."]);
  });

  test("B1 an overall place gained outside the class is silent", () => {
    const run = driveEngineer(samples(100, 130, 0.5, (at) => ({ PlayerCarPosition: at >= 110 ? 11 : 12, PlayerCarClassPosition: 4 })));
    expect(run.eventsOf("position-changed")).toEqual([]);
  });

  test("B1 the race finish reports the class position", () => {
    const finish = (classPosition: number) => driveEngineer(samples(2180, 2210, 0.5, (at) => ({
      ...lapValues(at / 100), ...flags(at >= 2195 ? checkered : white), PlayerCarPosition: 9, PlayerCarClassPosition: classPosition,
    }))).textsOf("race-finished");
    expect(finish(4)).toEqual(["Checkered flag. You finish P four."]);
    expect(finish(1)).toEqual(["Get in there! P one, you've won it!"]);
  });
});

describe("B2 pit road markers", () => {
  const markers = (inPits: (at: number) => boolean) => {
    const run = driveEngineer(samples(100, 160, 0.5, (at) => ({ OnPitRoad: inPits(at), Speed: inPits(at) ? 15 : 60 })));
    return run.events.filter(({ key }) => key === "pit-entry" || key === "pit-exit").map(({ at, key }) => [key, at]);
  };

  test("B2 entry and exit each fire once per visit", () => {
    expect(markers((at) => at >= 120 && at < 140)).toEqual([["pit-entry", 120], ["pit-exit", 140]]);
  });

  test("B2 starting in the pits is only the baseline", () => {
    expect(markers(() => true)).toEqual([]);
    expect(markers((at) => at < 130)).toEqual([["pit-exit", 130]]);
  });

  test("B2 a tow to the pits is not a pit entry", () => {
    const run = driveEngineer(samples(100, 160, 0.5, (at) => ({ IsOnTrack: at < 120 || at >= 130, OnPitRoad: at >= 122 && at < 145 })));
    expect(run.events.filter(({ key }) => key === "pit-entry" || key === "pit-exit").map(({ at, key }) => [key, at])).toEqual([["pit-exit", 145]]);
  });
});

describe("B3 rain", () => {
  const rain = (fraction: (at: number) => number) => driveEngineer(samples(100, 260, 1, (at) => ({ Precipitation: fraction(at) })));
  const LINE = "Rain conditions changed.";

  test("B3 rain starting, increasing and stopping are each called", () => {
    const run = rain((at) => (at < 130 ? 0 : at < 170 ? 0.2 : at < 220 ? 0.7 : 0));
    expect(run.eventsOf("rain-changed").map(({ payload }) => payload.bucket)).toEqual(["light", "heavy", "clear"]);
    expect(run.textsOf("rain-changed")).toEqual([LINE, LINE, LINE]);
  });

  for (const [name, low, high] of [["the first drops", 0.01, 0.03], ["heavy rain", 0.48, 0.52]] as const) {
    test(`B3 hovering at the ${name} boundary does not repeat`, () => {
      const run = rain((at) => (at < 120 ? low : Math.floor(at / 10) % 2 === 0 ? high : low));
      expect(run.textsOf("rain-changed")).toEqual([LINE]);
    });
  }
});

describe("B4 multiclass traffic by lap distance", () => {
  const FASTER_BEHIND = "Faster class behind.";
  const SLOWER_AHEAD = "Multiclass traffic ahead.";
  const RIVAL = 12;
  const LAP_S = { GT3: 100, GTP: 90 } as const;
  type ClassInfo = typeof GT3 | typeof GTP;
  const START_S = 1000;

  interface Approach {
    player: ClassInfo;
    rivalClass: ClassInfo;
    startProgress: number;
    /** Metres from the player to the rival, negative behind, by seconds since the start. */
    offsetM: (elapsed: number) => number;
    rival?: Partial<Entrant>;
    seconds?: number;
  }

  const drive = ({ player, rivalClass, startProgress, offsetM, rival, seconds = 60 }: Approach) => {
    const entrantsAt = (elapsed: number): Entrant[] => {
      const progress = startProgress + elapsed / LAP_S[player.className];
      return [
        { carIdx: PLAYER, ...player, bestLap: LAP_S[player.className], progress, position: 8, classPosition: 2 },
        { carIdx: RIVAL, ...rivalClass, bestLap: LAP_S[rivalClass.className], progress: progress + offsetM(elapsed) / TRACK_LENGTH_M, position: 1, classPosition: 1, ...rival },
      ];
    };
    return driveEngineer(
      samples(START_S, START_S + seconds, 0.5, (at) => {
        const entrants = entrantsAt(at - START_S);
        return { ...lapValues(entrants[0]!.progress), ...fieldValues(entrants) };
      }),
      sessionInfo({ entrants: entrantsAt(0) }),
    );
  };

  const CLOSING_MPS = TRACK_LENGTH_M / LAP_S.GTP - TRACK_LENGTH_M / LAP_S.GT3;
  const fromBehind = (elapsed: number) => -260 + CLOSING_MPS * elapsed;
  const fromAhead = (elapsed: number) => 260 - CLOSING_MPS * elapsed;
  const fasterBehind: Approach = { player: GT3, rivalClass: GTP, startProgress: 5.3, offsetM: fromBehind };
  const slowerAhead: Approach = { player: GTP, rivalClass: GT3, startProgress: 5.3, offsetM: fromAhead };

  test("B4 a second car of the class is called once the spacing between calls has passed", () => {
    const at = (elapsed: number): Entrant[] => {
      const progress = 5.3 + elapsed / LAP_S.GT3;
      const rival = (carIdx: number, offsetM: number): Entrant =>
        ({ carIdx, ...GTP, bestLap: LAP_S.GTP, progress: progress + offsetM / TRACK_LENGTH_M, position: 1, classPosition: 1 });
      return [
        { carIdx: PLAYER, ...GT3, bestLap: LAP_S.GT3, progress, position: 8, classPosition: 2 },
        rival(RIVAL, fromBehind(elapsed)), rival(RIVAL + 1, fromBehind(elapsed) - 150),
      ];
    };
    const run = driveEngineer(samples(START_S, START_S + 90, 0.5, (time) => {
      const entrants = at(time - START_S);
      return { ...lapValues(entrants[0]!.progress), ...fieldValues(entrants) };
    }), sessionInfo({ entrants: at(0) }));
    expect(run.eventsOf("multiclass-traffic").map(({ payload }) => payload.competitorIndex)).toEqual([RIVAL, RIVAL + 1]);
    const [first, second] = run.eventsOf("multiclass-traffic");
    expect(second!.at - first!.at).toBeGreaterThanOrEqual(30);
  });

  test("B4 a faster class behind is called once, through the pass", () => {
    const run = drive(fasterBehind);
    expect(run.textsOf("multiclass-traffic")).toEqual([FASTER_BEHIND]);
    const offset = fromBehind(run.timesOf("multiclass-traffic")[0]! - START_S);
    expect(offset).toBeLessThan(-50);
  });

  test("B4 a slower class ahead is called once, through the pass", () => {
    const run = drive(slowerAhead);
    expect(run.textsOf("multiclass-traffic")).toEqual([SLOWER_AHEAD]);
    const offset = fromAhead(run.timesOf("multiclass-traffic")[0]! - START_S);
    expect(offset).toBeGreaterThan(50);
  });

  test("B4 a faster class behind is called with the start/finish line between the cars", () => {
    const startProgress = 5.814;
    const run = drive({ ...fasterBehind, startProgress });
    expect(run.textsOf("multiclass-traffic")).toEqual([FASTER_BEHIND]);
    const elapsed = run.timesOf("multiclass-traffic")[0]! - START_S;
    const player = startProgress + elapsed / LAP_S.GT3;
    expect([Math.floor(player), Math.floor(player + fromBehind(elapsed) / TRACK_LENGTH_M)]).toEqual([6, 5]);
  });

  test("B4 a slower class ahead is called with the start/finish line between the cars", () => {
    const startProgress = 5.772;
    const run = drive({ ...slowerAhead, startProgress });
    expect(run.textsOf("multiclass-traffic")).toEqual([SLOWER_AHEAD]);
    const elapsed = run.timesOf("multiclass-traffic")[0]! - START_S;
    const player = startProgress + elapsed / LAP_S.GTP;
    expect([Math.floor(player), Math.floor(player + fromAhead(elapsed) / TRACK_LENGTH_M)]).toEqual([5, 6]);
  });

  const between = (points: readonly (readonly [at: number, offset: number])[]) => (elapsed: number) => {
    const next = points.findIndex(([at]) => at > elapsed);
    if (next < 0) return points.at(-1)![1];
    const [fromAt, from] = points[next - 1]!;
    const [toAt, to] = points[next]!;
    return from + ((to - from) * (elapsed - fromAt)) / (toAt - fromAt);
  };

  test("B4 a rival wavering inside one approach is called once and a new approach is called again", () => {
    const wavering = between([[0, -250], [25, -60], [45, -140], [65, -60]]);
    const twice = between([[0, -250], [25, -60], [55, -260], [80, -60]]);
    expect(drive({ ...fasterBehind, offsetM: wavering, seconds: 70 }).textsOf("multiclass-traffic")).toEqual([FASTER_BEHIND]);
    expect(drive({ ...fasterBehind, offsetM: twice, seconds: 85 }).textsOf("multiclass-traffic")).toEqual([FASTER_BEHIND, FASTER_BEHIND]);
  });

  for (const [name, rival] of [
    ["a pitted car", { onPitRoad: true, trackSurface: 2 }],
    ["a car not in the world", { trackSurface: -1 }],
    ["the pace car", { paceCar: true }],
    ["a class with no lap time", { bestLap: -1 }],
    ["a car of the same class", { ...GT3 }],
  ] as const) {
    test(`B4 ${name} is silent`, () => {
      expect(drive({ ...fasterBehind, rival }).eventsOf("multiclass-traffic")).toEqual([]);
    });
  }
});

describe("C1 timed races", () => {
  const RACE_S = 1000;
  const LAP_S = 95;
  const TOTAL_LAPS = 11;
  const PLAYER_LAST_LAP_AT = LAP_S * (TOTAL_LAPS - 1);
  const FINISH_AT = LAP_S * TOTAL_LAPS;
  const START_FUEL_L = 33.4;
  const LITRES_PER_LAP = [2.9, 3.2, 3.2, 2.7, 2.7, 2.7, 2.7, 2.7, 2.7, 2.7, 2.7, 2.7];
  const LEADER = 3;

  const fuelAt = (progress: number): number => {
    const completed = Math.floor(progress) - 1;
    const used = LITRES_PER_LAP.slice(0, completed).reduce((sum, litres) => sum + litres, 0);
    return START_FUEL_L - used - LITRES_PER_LAP[completed]! * (progress - Math.floor(progress));
  };

  const race = (extra: SdkValues = {}, leadS = 0) => {
    const leaderLeads = leadS > 0;
    return driveEngineer(samples(0, FINISH_AT + 5, 1, (at) => {
      const progress = 1 + at / LAP_S;
      const lastLap = progress >= 2 ? LAP_S : -1;
      const self: Entrant = { carIdx: PLAYER, ...GT3, bestLap: lastLap, progress, position: leaderLeads ? 2 : 1, classPosition: leaderLeads ? 2 : 1 };
      const leaderProgress = progress + leadS / LAP_S;
      const leader: Entrant = { carIdx: LEADER, ...GT3, bestLap: leaderProgress >= 2 ? LAP_S : -1, progress: leaderProgress, position: 1, classPosition: 1 };
      return {
        ...lapValues(progress),
        ...fieldValues(leaderLeads ? [self, leader] : [self]),
        ...flags(at >= FINISH_AT - leadS ? checkered : at >= PLAYER_LAST_LAP_AT - leadS ? white : 0),
        PlayerCarPosition: self.position!, PlayerCarClassPosition: self.classPosition!,
        LapLastLapTime: lastLap, LapBestLapTime: lastLap, FuelLevel: fuelAt(progress),
        SessionTimeRemain: Math.max(0, RACE_S - at),
        ...extra,
      };
    }), sessionInfo({ entrants: [{ carIdx: PLAYER, ...GT3 }, { carIdx: LEADER, ...GT3 }] }));
  };

  for (const [name, leadS] of [["leading", 0], ["three seconds behind the leader", 3]] as const) {
    test(`C1 time left is called and fuel is projected to the end of the white-flag lap when ${name}`, () => {
      const run = race({}, leadS);
      expect(run.textsOf("race-time-remaining")).toEqual([
        "Fifteen minutes remaining.", "Ten minutes remaining.", "Five minutes remaining.", "Two minutes remaining.", "One minute remaining.",
      ]);
      expect(run.timesOf("race-time-remaining")).toEqual([100, 400, 700, 880, 940]);

      const fuel = run.lines.filter(({ key }) => key === "fuel-save-required" || key === "fuel-to-finish");
      expect(fuel.map(({ key }) => key)).toEqual(["fuel-save-required", "fuel-to-finish"]);
      expect(fuel[0]!.text).toMatch(/save fuel|short on fuel/i);
      expect(fuel[1]!.text).toContain("enough fuel to finish");
      for (const { at, payload } of fuel) {
        expect(payload.basis).toBe("timed");
        expect(payload.estimatedRaceLapsRemaining as number).toBeCloseTo(TOTAL_LAPS - at / LAP_S, 5);
      }
      const withoutWhiteFlagLap = (RACE_S - fuel[0]!.at) / LAP_S;
      expect(fuel[0]!.payload.fuelLapsRemaining as number).toBeGreaterThan(withoutWhiteFlagLap);
    });
  }

  test("C1 a slower class is projected to its own finish, not the leader's lap count", () => {
    const LEADER_LAP_S = 80;
    const leaderAt = (at: number): Entrant => {
      const progress = 1 + at / LEADER_LAP_S;
      return { carIdx: LEADER, ...GTP, bestLap: progress >= 2 ? LEADER_LAP_S : -1, progress, position: 1, classPosition: 1 };
    };
    const run = driveEngineer(samples(0, FINISH_AT + 5, 1, (at) => {
      const progress = 1 + at / LAP_S;
      const lastLap = progress >= 2 ? LAP_S : -1;
      return {
        ...lapValues(progress),
        ...fieldValues([{ carIdx: PLAYER, ...GT3, bestLap: lastLap, progress, position: 2, classPosition: 1 }, leaderAt(at)]),
        ...flags(at >= 1040 ? checkered : at >= 960 ? white : 0),
        LapLastLapTime: lastLap, LapBestLapTime: lastLap, FuelLevel: fuelAt(progress),
        SessionTimeRemain: Math.max(0, RACE_S - at),
      };
    }), sessionInfo({ entrants: [{ carIdx: PLAYER, ...GT3 }, { carIdx: LEADER, ...GTP }] }));
    const projected = run.events.filter(({ payload }) => payload.basis === "timed");
    expect(projected.map(({ key }) => key)).toContain("push-now");
    for (const { at, payload } of projected) {
      expect(payload.estimatedRaceLapsRemaining as number).toBeCloseTo(TOTAL_LAPS - at / LAP_S, 5);
    }
  });

  test("C1 unlimited session time makes no time call and no timed fuel projection", () => {
    const run = race({ SessionTimeRemain: 604_800 });
    expect(run.eventsOf("race-time-remaining")).toEqual([]);
    expect(run.events.filter(({ payload }) => payload.basis === "timed" && payload.estimatedRaceLapsRemaining as number > 1)).toEqual([]);
  });

  test("C1 a lap-limited race makes no time call and projects fuel to the lap limit", () => {
    const run = race({ SessionLapsTotal: TOTAL_LAPS });
    expect(run.eventsOf("race-time-remaining")).toEqual([]);
    const [save] = run.eventsOf("fuel-save-required");
    expect(save!.payload.basis).toBe("laps");
    expect(save!.payload.estimatedRaceLapsRemaining as number).toBeCloseTo(TOTAL_LAPS - save!.at / LAP_S, 5);
  });
});

describe("C2 incident limit", () => {
  const FOUR_LEFT = "Four incident points left before the limit.";
  const TWO_LEFT = "Two incident points left before the limit.";
  const LIMIT = sessionInfo({ incidentLimit: "17x" });
  const counted = (count: (at: number) => number, info = LIMIT, team: (at: number) => number = count) =>
    driveEngineer(samples(100, 160, 0.5, (at) => ({ PlayerCarMyIncidentCount: count(at), PlayerCarTeamIncidentCount: team(at) })), info)
      .textsOf("incident-limit-near");
  const climbing = (at: number) => (at < 110 ? 11 : at < 120 ? 12 : at < 130 ? 13 : at < 140 ? 14 : at < 150 ? 15 : 16);

  test("C2 warnings come at 4 and at 2 points left", () => {
    expect(counted(climbing)).toEqual([FOUR_LEFT, TWO_LEFT]);
  });

  test("C2 one incident crossing both warnings speaks once with the true count", () => {
    expect(counted((at) => (at < 120 ? 12 : 16))).toEqual(["One incident point left before the limit."]);
  });

  test("C2 an unlimited or missing limit is silent", () => {
    expect(counted(climbing, sessionInfo({ incidentLimit: "unlimited" }))).toEqual([]);
    expect(counted(climbing, sessionInfo())).toEqual([]);
  });

  test("C2 the team count wins over the player count", () => {
    expect(counted(() => 3, LIMIT, climbing)).toEqual([FOUR_LEFT, TWO_LEFT]);
    expect(counted(climbing, LIMIT, () => 3)).toEqual([]);
  });

  test("C2 joining with 3 points left only arms, and the next warning still comes", () => {
    expect(counted(() => 14)).toEqual([]);
    expect(counted((at) => (at < 130 ? 14 : 15))).toEqual([TWO_LEFT]);
  });
});

describe("C3 debris flag", () => {
  const called = (bits: (at: number) => number) =>
    driveEngineer(samples(100, 160, 0.5, (at) => flags(bits(at)))).textsOf("flag-change").filter((line) => line !== "Clear flag.");

  test("C3 debris is called once per showing", () => {
    expect(called((at) => (at >= 105 ? debris : 0))).toEqual(["Debris on track."]);
    expect(called((at) => ((at >= 105 && at < 120) || at >= 135 ? debris : 0))).toEqual(["Debris on track.", "Debris on track."]);
  });

  test("C3 a blue flag is still called while debris is showing", () => {
    const blue = 0x20;
    expect(called((at) => (at >= 105 ? debris : 0) | (at >= 120 && at < 135 ? blue : 0))).toEqual(["Debris on track.", "Blue flag."]);
  });

  test("C3 yellow outranks debris and does not repeat the debris call when it clears", () => {
    expect(called((at) => (at >= 105 ? debris | yellow : 0))).toEqual(["Yellow flag."]);
    expect(called((at) => (at < 105 ? 0 : at >= 120 && at < 135 ? debris | yellow : debris))).toEqual(["Debris on track.", "Yellow flag."]);
  });
});

describe("C4 pace line-up", () => {
  const PARADE_LAPS = 3;
  const slot = (row: number, line: number): SdkValues => ({ CarIdxPaceRow: perCar(-1, { [PLAYER]: row }), CarIdxPaceLine: perCar(-1, { [PLAYER]: line }) });
  const pacing = (values: (at: number) => SdkValues, base: SdkValues = { SessionState: PARADE_LAPS }) =>
    driveEngineer(samples(100, 140, 0.5, (at) => ({ ...base, ...values(at) }))).textsOf("pace-lineup");

  test("C4 the row is called once while pacing and again only when it changes", () => {
    expect(pacing(() => slot(2, 1))).toEqual(["Line up in row three."]);
    expect(pacing((at) => slot(at < 120 ? 2 : 1, 1))).toEqual(["Line up in row three.", "Line up in row two."]);
  });

  test("C4 the row is called behind the pace car under caution", () => {
    expect(pacing(() => slot(4, 0), flags(caution))).toEqual(["Line up in row five."]);
    expect(pacing(() => slot(4, 0), flags(oneLapToGreen))).toEqual(["Line up in row five."]);
  });

  test("C4 an unassigned row or line is silent, and so is racing", () => {
    expect(pacing(() => slot(-1, -1))).toEqual([]);
    expect(pacing(() => slot(2, -1))).toEqual([]);
    expect(pacing(() => slot(2, 1), { SessionState: 4 })).toEqual([]);
  });
});

describe("D1 gaps to the cars around the player", () => {
  const PACE_CAR = 0;
  const AHEAD = 12;
  const AHEAD_2 = 30;
  const BEHIND = 20;
  const lap = (seconds: number): number => seconds / CLASS_LAP_S;
  const race = (rivals: (at: number) => readonly { carIdx: number; gapS: number; trackSurface?: number; lastLap?: number }[], until = 40, own: (at: number) => SdkValues = () => ({})) => {
    const field = (at: number): Entrant[] => {
      const progress = 3.9 + lap(at);
      return [
        { carIdx: PACE_CAR, ...GT3, paceCar: true, bestLap: -1, progress: progress + lap(1) },
        { carIdx: PLAYER, ...GT3, bestLap: 100, progress },
        ...rivals(at).map(({ carIdx, gapS, trackSurface = 3, lastLap = 100 }) => ({ carIdx, ...GT3, bestLap: lastLap, lastLap, trackSurface, progress: progress + lap(gapS) })),
      ];
    };
    return driveEngineer(
      samples(0, until, 0.5, (at) => ({ ...lapValues(3.9 + lap(at)), ...fieldValues(field(at)), ...own(at) })),
      sessionInfo({ entrants: field(0) }),
    );
  };

  test("D1 catching the car ahead across the start line is called with its car and gap", () => {
    const run = race((at) => [{ carIdx: AHEAD, gapS: 6 - at * 0.08 }]);
    const [event] = run.eventsOf("gap-ahead-closing");
    expect(event?.payload.competitorIndex).toBe(AHEAD);
    expect(event?.payload.gapSeconds as number).toBeCloseTo(6 - event!.at * 0.08, 0);
    expect(run.textsOf("gap-ahead-closing")).toHaveLength(1);
    expect(run.eventsOf("gap-behind-closing")).toEqual([]);
  });

  test("D1 a car closing from behind is called as behind", () => {
    const run = race((at) => [{ carIdx: BEHIND, gapS: -4 + at * 0.06 }]);
    expect(run.eventsOf("gap-behind-closing").map(({ payload }) => payload.competitorIndex)).toEqual([BEHIND]);
    expect(run.eventsOf("gap-ahead-closing")).toEqual([]);
  });

  test("D1 steady gaps make no gap call", () => {
    const run = race(() => [{ carIdx: AHEAD, gapS: 5 }, { carIdx: BEHIND, gapS: -3 }]);
    expect(run.events.filter(({ key }) => key.startsWith("gap-"))).toEqual([]);
  });

  test("D1 cars off track or out of the world make no gap call", () => {
    for (const trackSurface of [0, -1]) {
      const run = race((at) => [{ carIdx: AHEAD, gapS: 6 - at * 0.08, trackSurface }]);
      expect(run.events.filter(({ key }) => key.startsWith("gap-"))).toEqual([]);
    }
  });

  test("D1 a car ahead that lapped faster is called with its pace", () => {
    const run = race((at) => [{ carIdx: AHEAD, gapS: 5, lastLap: at < 12 ? 100 : 98 }], 60, (at) => ({ LapLastLapTime: at < 17 ? 100 : 101 }));
    expect(run.eventsOf("lap-pace-neighbour").map(({ payload }) => [payload.side, payload.deltaS])).toEqual([["ahead", -3]]);
  });

  test("D1 two cars fighting ahead are called once", () => {
    const run = race(() => [{ carIdx: AHEAD_2, gapS: 5.5 }, { carIdx: AHEAD, gapS: 5 }]);
    expect(run.eventsOf("battle-ahead").map(({ payload }) => payload.carCount)).toEqual([2]);
  });
});
