import { describe, expect, test } from "bun:test";
import { gunzipSync } from "node:zlib";
import {
  LMU_SCORING_INFO, LMU_SCORING_INFO_OFFSET, LMU_SCORING_VEHICLE, LMU_SCORING_VEHICLE_SIZE,
  LMU_SCORING_VEHICLES_OFFSET, LMU_TELEMETRY, LMU_TELEMETRY_HEADER_OFFSET, LMU_TELEMETRY_INFO_OFFSET, LMU_TELEMETRY_INFO_SIZE,
} from "@raceiq/capture-formats/lmu/layout";
import { LmuOpponentIdentityTracker } from "@raceiq/capture-formats/lmu/opponent-snapshot";
import { decodeLMUSourceFrame, encodeLMUSourceFrame } from "@raceiq/capture-formats/lmu/source-frame";
import { iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { LMU_LAP_DETECTOR_POLICY } from "@raceiq/game-lmu/lap-policy";
import { normalizeLMUSourceFrame } from "@raceiq/game-lmu/normalizer";
import { makeLmuOpponentCapture } from "@raceiq/game-lmu/test-support/opponents";
import { LapDetector } from "@raceiq/game-sdk/lap-detection/detector";
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { GapTrendTracker } from "@raceiq/live-engineer-core/gap-trend";
import { LiveEngineerVoiceEngine } from "@raceiq/live-engineer-core/live-engineer-voice-engine";
import { RaceEventDetector } from "@raceiq/live-engineer-core/race-events/detector";
import { projectFlags } from "@raceiq/overlays/flags";
import { StrategyRebuild } from "@raceiq/race-strategy-core/server/strategy-rebuild";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";
import { isRaceEngineerFlagSegment } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import type { FlagSectorScope } from "@raceiq/shared/racing/flag-sector-scope";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";

initGameAdapters();
initServerGameAdapters();

const PLAYER_ID = 42;
const OPPONENT_ID = "7";
const PLAYER = LMU_SCORING_VEHICLES_OFFSET;
const OPPONENT = PLAYER + LMU_SCORING_VEHICLE_SIZE;
const TELEMETRY = LMU_TELEMETRY_INFO_OFFSET;
const SCORING = LMU_SCORING_INFO_OFFSET;
const YELLOW = 1;
const CLEAR = 11;
const START_MS = 1_790_000_000_000;

function* capturedPackets(): Generator<{ packet: TelemetryPacket; memory: Buffer }> {
  for (const record of iterateSessionCaptureRecords(gunzipSync(makeLmuOpponentCapture()), 0, { strict: true })) {
    if (record.kind !== "frame") continue;
    const source = decodeLMUSourceFrame(Buffer.from(record.frame))!;
    yield { packet: normalizeLMUSourceFrame(source)!, memory: Buffer.from(source.rawSharedMemory!) };
  }
}

const firstFrameMemory = capturedPackets().next().value!.memory;

/** Runs shared memory through the capture, normalizer, live projection, gap trend and callout stages. */
class LiveChain {
  readonly memory = Buffer.from(firstFrameMemory);
  private readonly identities = new LmuOpponentIdentityTracker();
  private readonly projector = new LiveTelemetryProjector();
  private readonly gaps = new GapTrendTracker();
  readonly detector = new RaceEventDetector({ allowUnsupportedGame: true });
  flagsEnabled = true;
  readonly spokenFlags: string[] = [];
  private readonly engine = new LiveEngineerVoiceEngine({
    flagCalloutsEnabled: () => this.flagsEnabled,
    emit: (message) => {
      if (message.type === "live-engineer-voice-line" && message.segmentIds.some(isRaceEngineerFlagSegment)) this.spokenFlags.push(message.text);
    },
  });
  private elapsedS = 200;
  private sequence = 0n;
  private schema: LiveTelemetrySchemaMessageV1 | undefined;

  constructor() {
    const { memory } = this;
    memory.writeInt32LE(10, SCORING + LMU_SCORING_INFO.session);
    memory.writeUInt8(5, SCORING + LMU_SCORING_INFO.gamePhase);
    for (const vehicle of [PLAYER, OPPONENT]) memory.writeUInt8(0, vehicle + LMU_SCORING_VEHICLE.inPits);
    memory.writeDoubleLE(50, PLAYER + LMU_SCORING_VEHICLE.timeIntoLap);
    memory.writeDoubleLE(52, OPPONENT + LMU_SCORING_VEHICLE.timeIntoLap);
    memory.writeFloatLE(-2, TELEMETRY + LMU_TELEMETRY.timeGapCarAhead);
    memory.writeFloatLE(0, TELEMETRY + LMU_TELEMETRY.timeGapCarBehind);
    memory.writeUInt8(0, TELEMETRY + LMU_TELEMETRY.trackLimitsSteps);
    memory.writeUInt8(0, TELEMETRY + LMU_TELEMETRY.lapInvalidated);
    this.opponentBeyondEdge(-2);
  }

  opponentBeyondEdge(metres: number): void {
    this.memory.writeDoubleLE(6, OPPONENT + LMU_SCORING_VEHICLE.trackEdge);
    this.memory.writeDoubleLE(6 + metres, OPPONENT + LMU_SCORING_VEHICLE.pathLateral);
  }

  step(seconds = 0.1) {
    this.elapsedS += seconds;
    this.sequence += 1n;
    const { memory } = this;
    memory.writeDoubleLE(this.elapsedS, SCORING + LMU_SCORING_INFO.currentElapsedTime);
    memory.writeDoubleLE(this.elapsedS, TELEMETRY + LMU_TELEMETRY.elapsedTime);
    const receivedAtMs = START_MS + this.elapsedS * 1000;
    const encoded = encodeLMUSourceFrame(memory, receivedAtMs, { context: {
      schemaVersion: 1, status: "active", playerVehicleId: PLAYER_ID, supplemental: [],
      competitors: this.identities.snapshot(memory, "live-chain", this.sequence, PLAYER_ID)!,
      key: { sessionKey: "live-chain", captureSequence: String(this.sequence), frameTime: { domain: "session", milliseconds: this.elapsedS * 1000 } },
    } })!;
    const packet = normalizeLMUSourceFrame(decodeLMUSourceFrame(encoded)!)!;
    const { schema, frame, semanticFrame, radarFrame } = this.projector.project({ packet, receivedAtMs });
    this.schema = schema ?? this.schema;
    const gapTrend = this.gaps.feed(radarFrame!, this.elapsedS * 1000);
    const batch = this.detector.detect(semanticFrame, { gapTrend });
    this.engine.consume(batch);
    const { events } = batch;
    return { schema: this.schema!, frame: { ...frame!, context: { ...frame!.context, gapTrend } }, gapTrend, events };
  }
}

describe("LMU live chain", () => {
  test("reads the virtual energy of another car by vehicle ID, and leaves it out for a car without any", () => {
    const { memory } = new LiveChain();
    const other = TELEMETRY + LMU_TELEMETRY_INFO_SIZE;
    memory.writeUInt8(2, LMU_TELEMETRY_HEADER_OFFSET);
    memory.writeInt32LE(Number(OPPONENT_ID), other + LMU_TELEMETRY.id);
    const energyWhen = (fraction: number) => {
      memory.writeFloatLE(fraction, other + LMU_TELEMETRY.virtualEnergy);
      const { value, state } = new LmuOpponentIdentityTracker().snapshot(memory, "energy", 1n, PLAYER_ID)!
        .find(({ vehicleId }) => vehicleId === Number(OPPONENT_ID))!.channels["fuel.competitor.virtual-energy"]!;
      return [value, state];
    };
    expect(energyWhen(0.75)).toEqual([0.75, "ok"]);
    expect(energyWhen(0)).toEqual([null, "missing"]);
  });

  test("flags follow the sector the player is in", () => {
    const chain = new LiveChain();
    chain.memory.writeUInt8(0, SCORING + LMU_SCORING_INFO.yellowFlagState);
    chain.memory.set([CLEAR, YELLOW, CLEAR], SCORING + LMU_SCORING_INFO.sectorFlags);
    const flagsIn = (sector: number) => {
      chain.memory.writeInt32LE(sector, TELEMETRY + LMU_TELEMETRY.currentSector);
      const { schema, frame } = chain.step();
      return projectFlags(schema, frame);
    };
    expect([flagsIn(0), flagsIn(1), flagsIn(2)]).toEqual([
      { state: "live", flags: ["green"] }, { state: "live", flags: ["yellow"] }, { state: "live", flags: ["green"] },
    ]);
  });

  describe("spoken flags while a yellow is out of the chosen sectors", () => {
    const FCY = 2;
    const RED = 7;
    interface Phase { sector: number; yellow?: readonly number[]; state?: number; blue?: boolean }
    const speak = (scope: FlagSectorScope, phases: readonly Phase[], enabled: readonly boolean[] = []): string[][] => {
      const chain = new LiveChain();
      chain.detector.setFlagSectorScope(scope);
      return phases.map(({ sector, yellow = [], state = 0, blue = false }, index) => {
        chain.flagsEnabled = enabled[index] ?? true;
        chain.memory.writeInt32LE(sector - 1, TELEMETRY + LMU_TELEMETRY.currentSector);
        chain.memory.set([1, 2, 3].map((value) => yellow.includes(value) ? YELLOW : CLEAR), SCORING + LMU_SCORING_INFO.sectorFlags);
        chain.memory.writeUInt8(state, SCORING + LMU_SCORING_INFO.yellowFlagState);
        chain.memory.writeUInt8(blue ? 6 : 0, PLAYER + LMU_SCORING_VEHICLE.primaryFlag);
        const before = chain.spokenFlags.length;
        for (let step = 0; step < 100; step += 1) chain.step();
        return chain.spokenFlags.slice(before);
      });
    };
    const quiet: Phase = { sector: 1 };
    const said = (text: string) => [expect.stringContaining(text)];

    test.each<{ name: string; scope: FlagSectorScope; phases: Phase[]; calls: unknown[] }>([
      { name: "the called sector clears", scope: "current", phases: [{ sector: 2 }, { sector: 2, yellow: [2] }, { sector: 3, yellow: [1, 2] }, { sector: 3, yellow: [1] }],
        calls: [[], said("sector two"), [], []] },
      { name: "the next sector clears", scope: "current-and-next", phases: [{ sector: 3 }, { sector: 3, yellow: [1] }, { sector: 3, yellow: [1, 2] }, { sector: 3, yellow: [2] }],
        calls: [[], said("sector one"), [], ["Sector one clear."]] },
      { name: "a red flag ends", scope: "current", phases: [quiet, { sector: 1, yellow: [2], state: RED }, { sector: 1, yellow: [2] }], calls: [[], said("ed flag"), said("sector two")] },
      { name: "a blue flag ends", scope: "current", phases: [quiet, { sector: 1, yellow: [2], blue: true }, { sector: 1, yellow: [2] }, { sector: 1 }],
        calls: [[], said("lue flag"), [], []] },
      { name: "a full-course yellow follows it", scope: "current", phases: [{ sector: 2 }, { sector: 2, yellow: [2] }, { sector: 3, yellow: [1] }, { sector: 3, state: FCY }],
        calls: [[], said("sector two"), [], said("ellow flag")] },
    ])("never claims green when $name", ({ scope, phases, calls }) => {
      expect(speak(scope, phases)).toEqual(calls as string[][]);
    });

    test("name only the chosen sectors while a yellow elsewhere stays out", () => {
      expect(speak("current-and-next", [
        { sector: 1 }, { sector: 1, yellow: [1] }, { sector: 2, yellow: [1] }, { sector: 2, yellow: [1, 2] },
        { sector: 2, yellow: [1, 2, 3] }, { sector: 2, yellow: [1, 3] }, { sector: 2, yellow: [3] }, { sector: 2 },
      ])).toEqual([[], said("sector one"), [], said("sector two"), said("sectors two and three"), ["Sector two clear, sector three still yellow."], [], said("reen")]);
    });

    test("stay silent while flag callouts are off, and return when switched back on", () => {
      const yellow: Phase = { sector: 1, yellow: [1] };
      expect(speak("all", [quiet, yellow, { sector: 1, state: RED }, quiet, yellow], [true, false, false, false, true])).toEqual([[], [], [], [], said("sector one")]);
    });
  });

  test("a current-sector scope calls a yellow only once the player reaches it", () => {
    const chain = new LiveChain();
    chain.detector.setFlagSectorScope("current");
    chain.memory.writeUInt8(0, SCORING + LMU_SCORING_INFO.yellowFlagState);
    const flagCalls = (sector: number, flags: number[]) => {
      chain.memory.writeInt32LE(sector, TELEMETRY + LMU_TELEMETRY.currentSector);
      chain.memory.set(flags, SCORING + LMU_SCORING_INFO.sectorFlags);
      return Array.from({ length: 5 }, () => chain.step().events).flat().filter((event) => event.eventKey === "flag-change").map((event) => event.payload.current);
    };
    const yellow = [CLEAR, YELLOW, CLEAR];
    const clear = [CLEAR, CLEAR, CLEAR];
    expect([flagCalls(0, clear), flagCalls(0, yellow), flagCalls(1, yellow), flagCalls(2, yellow), flagCalls(2, clear)])
      .toEqual([[], [], ["yellow"], ["yellow"], ["green"]]);
  });

  for (const [cause, offset] of [["a track-limits step", LMU_TELEMETRY.trackLimitsSteps], ["an invalidated lap", LMU_TELEMETRY.lapInvalidated]] as const) {
    test(`${cause} calls out one player track cut`, () => {
      const chain = new LiveChain();
      const cutsOver = (steps: number) => Array.from({ length: steps }, () => chain.step().events).flat().filter((event) => event.eventKey === "track-cut").length;
      expect(cutsOver(20)).toBe(0);
      chain.memory.writeUInt8(1, TELEMETRY + offset);
      expect(cutsOver(20)).toBe(1);
    });
  }

  test.each<{ opponent: string; player: string; calls: unknown[] }>([
    { opponent: "Hyper", player: "GT3", calls: [{ competitorIndex: 7, behind: true, faster: true }] },
    { opponent: "GT3", player: "Hyper", calls: [] },
    { opponent: "GT3", player: "GT3", calls: [] },
  ])("a $opponent closing to 100 m behind a $player is called only when its class is faster", ({ opponent, player, calls }) => {
    const chain = new LiveChain();
    const { memory } = chain;
    const straight = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const write = (offset: number, values: readonly number[]) => values.forEach((value, axis) => memory.writeDoubleLE(value, offset + axis * 8));
    write(TELEMETRY + LMU_TELEMETRY.position, [10, 0, 10]);
    write(TELEMETRY + LMU_TELEMETRY.orientation, straight);
    for (const [vehicle, carClass] of [[PLAYER, player], [OPPONENT, opponent]] as const) {
      memory.fill(0, vehicle + LMU_SCORING_VEHICLE.vehicleClass, vehicle + LMU_SCORING_VEHICLE.vehicleClass + 32);
      memory.write(carClass, vehicle + LMU_SCORING_VEHICLE.vehicleClass, "utf8");
      write(vehicle + LMU_SCORING_VEHICLE.orientation, straight);
      write(vehicle + LMU_SCORING_VEHICLE.localVelocity, [0, 0, -60]);
      write(vehicle + LMU_SCORING_VEHICLE.position, [10, 0, 10]);
    }
    const called: unknown[] = [];
    for (let metres = 300; metres >= 100; metres -= 5) {
      write(OPPONENT + LMU_SCORING_VEHICLE.position, [10, 0, 10 + metres]);
      called.push(...chain.step().events.filter((event) => event.eventKey === "multiclass-traffic").map((event) => event.payload));
    }
    expect(called).toEqual(calls);
  });

  test("repeated opponent cuts grade the car ahead as risky and call it out", () => {
    const chain = new LiveChain();
    const called: string[] = [];
    const hold = (metres: number) => {
      chain.opponentBeyondEdge(metres);
      for (let index = 0; index < 20; index += 1) {
        const { events } = chain.step();
        called.push(...events.map((event) => event.eventKey).filter((key) => key.startsWith("risky-driver")));
      }
      return chain.step();
    };
    hold(-2);
    for (let cut = 0; cut < 6; cut += 1) hold(3);
    expect(hold(-2).gapTrend!.riskyCars).toEqual([]);
    for (let cut = 0; cut < 6; cut += 1) { hold(3); hold(-2); }
    const { gapTrend } = hold(-2);
    expect(gapTrend!.riskyCars).toMatchObject([{ carId: OPPONENT_ID, level: "high", trackCutCount: 6 }]);
    expect(called).toEqual(["risky-driver-ahead"]);
  });
});

describe("LMU partial laps", () => {
  test("a lap joined after the start line gives no tire or fuel rate; the next full lap does", async () => {
    const strategy = new StrategyRebuild(1, "driver", "2026-01-01T00:00:00.000Z");
    const detector = new LapDetector({
      db: new CapturingDbAdapter(), bypassPacketRateFilter: true, policy: LMU_LAP_DETECTOR_POLICY,
      callbacks: { onLapComplete: (event) => { partial.push(event.isPartial === true); strategy.prepare(event); } },
    });
    const partial: boolean[] = [];
    let index = 0;
    for (const { packet } of capturedPackets()) {
      index += 1;
      if (index < 8) continue;
      const wear = 0.1 + index * 0.0001;
      const sample = { ...packet, lmu: { ...packet.lmu!, inPits: false }, Fuel: 0.9 - index * 0.0001, TireWearFL: wear, TireWearFR: wear, TireWearRL: wear, TireWearRR: wear };
      strategy.ensure(sample);
      await detector.feed(sample);
    }
    expect(partial).toEqual([true, false, false]);
    const [joined, full] = strategy.contributions.map(({ contribution }) => contribution);
    expect(joined).toMatchObject({ fuelUsed: null, tireWear: [null, null, null, null] });
    expect(full!.fuelUsed).toBeCloseTo(0.0239, 4);
    for (const wear of full!.tireWear) expect(wear).toBeCloseTo(0.0239, 4);
  });
});
