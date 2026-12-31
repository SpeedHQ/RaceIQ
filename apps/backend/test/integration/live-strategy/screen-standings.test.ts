import { afterAll, expect, test } from "bun:test";
import { answerEngineerQuery, readEngineerBrief } from "@raceiq/backend-core/live-strategy/engineer-queries";
import { LiveScreenStandings } from "@raceiq/backend-core/live-strategy/screen-standings/live";
import { ScreenStandingsService } from "@raceiq/backend-core/live-strategy/screen-standings/service";
import { LiveTelemetryPipeline, stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { CapturingDbAdapter, CapturingWsAdapter, NullSessionRecorderAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { parseForzaPacket } from "@raceiq/game-fm-2023/parser";
import { createScreenStandingsRoutes } from "@raceiq/settings/server";
import type { ScreenRow, ScreenStandingsConfig, ScreenStandingsGame, ScreenStandingsSettings, ScreenStandingsStatus } from "@raceiq/shared/telemetry/live/screen-standings";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { Effect, ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import { initServerGameAdapters } from "../../../src/games/init";

initGameAdapters();
initServerGameAdapters();
afterAll(() => stopMaintenanceTasks());

/** A Forza "dash" datagram with the race on and everything else zero. */
function basePacket(): TelemetryPacket {
  const datagram = Buffer.alloc(331);
  datagram.writeInt32LE(1, 0);
  const packet = parseForzaPacket(datagram);
  if (!packet) throw new Error("The Forza parser rejected the datagram");
  return packet;
}
const REGION = { x: 0.02, y: 0.1, width: 0.2, height: 0.3 };
const ROUTE = "/api/live/screen-standings";
const CONTEXT = { lastDiscussedCarId: null, plan: null, allTimeBest: null };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

type Cells = Partial<Record<"position" | "name" | "gap" | "carNumber" | "penalty", string>> & Pick<Partial<ScreenRow>, "gapColor" | "offLap" | "isPlayer">;
const row = ({ gapColor = null, offLap = null, isPlayer = null, ...cells }: Cells): ScreenRow => {
  const read = (text: string | undefined) => text === undefined ? null : { text, confidence: 0.95 };
  return { position: read(cells.position), name: read(cells.name), gap: read(cells.gap), carNumber: read(cells.carNumber), penalty: read(cells.penalty), gapColor, offLap, isPlayer };
};

const forzaBoard = (gapAhead = "+0.1"): ScreenRow[] => [
  row({ position: "1", name: "Leader", gap: "+31.4" }),
  row({ position: "8", name: "DriverAhead12", gap: gapAhead }),
  row({ position: "9", name: "Me", gap: "--", isPlayer: true }),
  row({ position: "10", name: "DriverBehind34", gap: "-0.2" }),
];
const acEvoBoard = [
  row({ position: "12", name: "Sam Sample", gap: "-16.6", gapColor: "green", carNumber: "77", offLap: true, penalty: "+5.0s" }),
  row({ position: "3", name: "Alex Example", gap: "-0.3", gapColor: "green", carNumber: "11", offLap: false }),
  row({ position: "4", name: "Me", gap: "+0.0", gapColor: "red", carNumber: "5", isPlayer: true }),
  row({ position: "5", name: "Kim Case", gap: "+10.1", gapColor: "red", carNumber: "21", offLap: false }),
];

async function race(gameId: ScreenStandingsGame, position: number, isEnabled = true) {
  const template = basePacket();
  let nowMs = Date.now();
  let sequence = 0;
  let step = 0;
  const settings: ScreenStandingsSettings = { "fm-2023": { enabled: false, region: null }, "ac-evo": { enabled: false, region: null }, [gameId]: { enabled: isEnabled, region: REGION } };
  const clock = ManagedRuntime.make(TestClock.layer());
  const live = new LiveScreenStandings({ now: () => nowMs, settings: () => settings, runFork: (effect) => clock.runFork(effect) });
  let isTrusted = true;
  const service = new ScreenStandingsService({
    live: { read: async (read) => live.read(read), state: async () => live.state, questionAsked: () => live.questionAsked() },
    settings: () => settings, runningGame: () => gameId, now: () => nowMs, runFork: (effect) => clock.runFork(effect),
  });
  live.onChange = () => service.changed();
  const app = createScreenStandingsRoutes(Object.assign(service, { isTrustedLocalRequest: () => isTrusted }));
  const pipeline = new LiveTelemetryPipeline(new CapturingDbAdapter(), new CapturingWsAdapter(), {
    bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true, recorder: new NullSessionRecorderAdapter(), engineerEnabled: true, screenStandings: live,
  });
  const drive = async (changes: Partial<TelemetryPacket> = {}) => {
    const packet = structuredClone(template);
    const elapsed = step++ / 10;
    Object.assign(packet, { gameId, CarOrdinal: 1, TrackOrdinal: 1, IsRaceOn: 1, RacePosition: position, LapNumber: 2, CurrentLap: elapsed, LastLap: 90, CurrentRaceTime: 90 + elapsed, TimestampMS: 1_000_000 + elapsed * 1000, DistanceTraveled: 5_000 + elapsed * 50, Speed: 50, ...changes });
    if (gameId === "ac-evo") {
      packet.acc = {
        isValidLap: true, pitStatus: "out", flagStatus: "none",
        acEvo: { sessionType: "race", normalizedCarPosition: 0.2, playerCarIndex: 10, competitorCarIndexes: [10], competitorCarNumbers: ["5"], carPositionX: [0], carPositionY: [0], carPositionZ: [0] },
      } as unknown as TelemetryPacket["acc"];
    }
    await pipeline.processPacket(packet);
    nowMs += 100;
  };
  const send = (path: string, method: string, body?: unknown) => Promise.resolve(app.request(`${ROUTE}${path}`, {
    method, ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  }));
  const post = async (rows: ScreenRow[]) => (await send("/reads", "POST", { version: 1, gameId, sequence: sequence++, capturedAgoMs: 0, rows })).json() as Promise<{ capture: boolean }>;
  let watched = 0;
  /** Two reads a quarter of a second apart every 5 seconds, as the shell posts them. */
  const watch = async (...boards: ScreenRow[][]) => {
    for (const rows of boards) {
      const packets = watched++ % 2 === 0 ? 45 : 5;
      for (let packet = 0; packet < packets; packet++) await drive();
      await post(rows);
    }
  };
  const ask = (target: string) => {
    const answer = answerEngineerQuery(pipeline.engineerSession, "get_gaps", { target }, CONTEXT);
    if (answer.status !== "ok") throw new Error(JSON.stringify(answer));
    return answer;
  };
  const penalties = () => answerEngineerQuery(pipeline.engineerSession, "get_session_data", { search: "penalties" }, CONTEXT);
  const status = async () => (await (await send("/status", "GET")).json()) as ScreenStandingsStatus;
  const config = async () => (await (await send("/config", "GET")).json()) as ScreenStandingsConfig;
  return { app, clock, live, service, pipeline, drive, watch, post, ask, penalties, send, status, config, wait: (ms: number) => { nowMs += ms; }, trust: (value: boolean) => { isTrusted = value; } };
}

test("A1: Forza answers both gaps with names once the board is read", async () => {
  const { watch, ask, pipeline } = await race("fm-2023", 9);
  await watch(forzaBoard(), forzaBoard());
  expect(ask("next").data).toMatchObject({ carId: "screen:8", name: "DriverAhead12", position: 8, relation: "ahead", gapS: 0.1, gapScope: "race" });
  expect(ask("next").limitations.join(" ")).toContain("read from the screen");
  expect(ask("behind").data).toMatchObject({ name: "DriverBehind34", position: 10, relation: "behind", gapS: 0.2 });
  expect(ask("DriverBehind34").data.position).toBe(10);
  expect(readEngineerBrief(pipeline.engineerSession, CONTEXT.plan)!.ahead).toMatchObject({ name: "DriverAhead12", gapS: 0.1 });
});

test("A4: a closing Forza gap is reported as closing by the live pipeline", async () => {
  const { watch, pipeline } = await race("fm-2023", 9);
  await watch(...Array.from({ length: 32 }, (_, index) => forzaBoard(`+${(5 - Math.floor(index / 2) * 5 * 0.02).toFixed(1)}`)));
  expect(pipeline.engineerSession!.history.latest!.gapTrend!.ahead).toMatchObject({ carId: "screen:8", direction: "closing" });
  expect(pipeline.engineerSession!.history.latest!.gapTrend!.behind).toMatchObject({ direction: "stable" });
});

test("A9/A10: AC Evo tells rivals from traffic and says who has a penalty", async () => {
  const { watch, ask, penalties } = await race("ac-evo", 4);
  await watch(acEvoBoard, acEvoBoard, acEvoBoard);
  expect(ask("next").data).toMatchObject({ name: "Alex Example", position: 3, gapS: 0.3, gapScope: "race" });
  expect(ask("behind").data).toMatchObject({ name: "Kim Case", position: 5, gapS: 10.1, gapScope: "race" });
  const traffic = ask("p12");
  expect(traffic.data).toMatchObject({ name: "Sam Sample", relation: "ahead", gapS: 16.6, gapScope: "on-track", penalty: { kind: "time", seconds: 5 } });
  expect(traffic.limitations.join(" ")).toContain("traffic");
  expect(penalties()).toMatchObject({ status: "ok", data: { values: [{ value: [{ car: "Sam Sample", position: 12, penalty: "5 s" }] }] } });
});

test("a time penalty longer than the gap says what it changes", async () => {
  const { watch, ask } = await race("ac-evo", 4);
  const board = acEvoBoard.map((entry, index) => index === 1 || index === 2 ? { ...entry, penalty: { text: "+20.0s", confidence: 0.95 } } : entry);
  await watch(board, board, board);
  expect(ask("next").data.penaltyEffect).toBe("player-inside-penalty");
  expect(ask("behind").data.penaltyEffect).toBe("position-at-risk");
});

test("A5/A11: with the setting off nothing is read and answers stay as before", async () => {
  const { watch, post, pipeline, config, status } = await race("fm-2023", 9, false);
  await watch(forzaBoard(), forzaBoard());
  expect([await post(forzaBoard()), (await config()).capture, (await status()).state]).toEqual([{ capture: false }, false, "off"]);
  expect(answerEngineerQuery(pipeline.engineerSession, "get_gaps", { target: "next" }, CONTEXT)).toEqual({ status: "unavailable", reason: "The game does not report the other cars." });
  expect(pipeline.engineerSession!.history.latest!.gapTrend).toBeNull();
});

test("a distance penalty is told without its amount", async () => {
  const { watch, ask, penalties, pipeline } = await race("fm-2023", 9);
  const board = forzaBoard().map((entry, index) => index === 1 || index === 2 ? { ...entry, penalty: { text: "0.480 MI", confidence: 0.95 } } : entry);
  await watch(board, board, board);
  expect(ask("next").data.penalty).toEqual({ kind: "distance" });
  const brief = readEngineerBrief(pipeline.engineerSession, CONTEXT.plan)!;
  expect(brief.status.penalty).toEqual({ kind: "distance" });
  expect(penalties()).toMatchObject({ status: "ok", data: { values: [{ value: [{ car: "player" }, { car: "DriverAhead12" }] }] } });
  expect(JSON.stringify([ask("next"), brief, penalties()])).not.toContain("0.48");
});

test("a request the shell never answers is dropped after 15 seconds", async () => {
  const { app, send, config, clock } = await race("fm-2023", 9);
  const request = async () => (await (await send("/snapshot", "POST", { gameId: "fm-2023" })).json() as { requestId: string }).requestId;
  await request();
  await clock.runPromise(TestClock.adjust("15 seconds"));
  expect((await config()).snapshot).toBeNull();
  const requestId = await request();
  await app.request(`${ROUTE}/snapshot/${requestId}`, { method: "PUT", headers: { "content-type": "image/png" }, body: PNG });
  await send(`/snapshot/${requestId}/test`, "POST", { gameId: "fm-2023", region: REGION });
  expect((await config()).test).not.toBeNull();
  await clock.runPromise(TestClock.adjust("15 seconds"));
  expect([(await config()).test, (await send(`/snapshot/${requestId}`, "GET")).status]).toEqual([null, 200]);
  await clock.dispose();
});

test("status follows the shell, the race and the board", async () => {
  const { watch, drive, config, status, send, wait } = await race("fm-2023", 9);
  await drive();
  expect((await status()).state).toBe("unsupported");
  expect(await config()).toMatchObject({ gameId: "fm-2023", capture: true, region: REGION });
  await watch(forzaBoard(), forzaBoard());
  expect(await status()).toMatchObject({ state: "reading", latest: { playerPosition: 9 } });
  await send("/problem", "PUT", { problem: "capture-failed" });
  expect((await status()).state).toBe("capture-failed");
  await send("/problem", "PUT", { problem: null });
  for (let pair = 0; pair < 4; pair++) {
    await watch([], []);
    await config();
  }
  expect((await status()).state).toBe("unreadable");
  wait(1_000);
  expect((await status()).state).toBe("waiting-for-race");
});

test("A13: a question reads the board at once and the answer uses that read", async () => {
  const { live, service, watch, drive, post, ask, config } = await race("fm-2023", 9);
  await watch(forzaBoard("+3.0"), forzaBoard("+3.0"));
  const { readRequest } = await config();
  service.questionAsked();
  expect((await config()).readRequest).toBe(readRequest + 1);
  const waiting = live.questionRead();
  await drive();
  await post(forzaBoard("+2.8"));
  await waiting;
  expect(ask("next").data.gapS).toBe(2.8);
});

test("a held config request is answered when there is news, after 2 seconds, or when it ends", async () => {
  const { app, service, clock, watch, drive, send, config } = await race("fm-2023", 9);
  await watch(forzaBoard(), forzaBoard());
  const settle = () => Bun.sleep(5);
  const hold = async (signal?: AbortSignal) => {
    const { readRequest } = await config();
    const answer: { config: ScreenStandingsConfig | null } = { config: null };
    void Promise.resolve(app.request(new Request(`http://localhost${ROUTE}/config?after=${readRequest}`, { signal }))).then(async (response) => { answer.config = await response.json() as ScreenStandingsConfig; });
    await settle();
    expect(answer.config).toBeNull();
    return { answer, readRequest };
  };
  const newsAfter = async (change: () => unknown) => {
    const { answer, readRequest } = await hold();
    await change();
    await settle();
    return { ...answer.config!, isAskedAgain: answer.config?.readRequest !== readRequest };
  };

  expect(await newsAfter(() => service.questionAsked())).toMatchObject({ isAskedAgain: true });
  await watch(forzaBoard());
  expect(await newsAfter(() => drive({ LapNumber: 3 }))).toMatchObject({ isAskedAgain: true, capture: true });
  expect(await newsAfter(() => drive({ IsRaceOn: 0 }))).toMatchObject({ capture: false });
  let requestId = "";
  expect((await newsAfter(async () => { ({ requestId } = await (await send("/snapshot", "POST", { gameId: "fm-2023" })).json() as { requestId: string }); })).snapshot).toEqual({ requestId, gameId: "fm-2023" });
  await app.request(`${ROUTE}/snapshot/${requestId}`, { method: "PUT", headers: { "content-type": "image/png" }, body: PNG });
  expect((await newsAfter(() => send(`/snapshot/${requestId}/test`, "POST", { gameId: "fm-2023", region: REGION }))).test).toMatchObject({ requestId });
  expect(await newsAfter(() => clock.runPromise(TestClock.adjust("2 seconds")))).toMatchObject({ isAskedAgain: false });

  // A change between two held requests answers the next one at once.
  const { readRequest } = await config();
  await send("/snapshot", "POST", { gameId: "fm-2023" });
  expect(await (await send(`/config?after=${readRequest}`, "GET")).json()).toMatchObject({ snapshot: { gameId: "fm-2023" } });

  const abort = new AbortController();
  const left = await hold(abort.signal);
  abort.abort();
  await settle();
  expect(left.answer.config).not.toBeNull();
  const last = await hold();
  service.close();
  await settle();
  expect(last.answer.config).not.toBeNull();
  await clock.dispose();
});

test("snapshot and test go from the client to the shell and back, and are dropped after five minutes", async () => {
  const { app, send, config, clock, trust } = await race("fm-2023", 9);
  const { requestId } = await (await send("/snapshot", "POST", { gameId: "fm-2023" })).json() as { requestId: string };
  const put = (body: Uint8Array<ArrayBuffer>, id = requestId) => app.request(`${ROUTE}/snapshot/${id}`, { method: "PUT", headers: { "content-type": "image/png" }, body });
  expect([(await config()).snapshot, (await send(`/snapshot/${requestId}`, "GET")).status]).toEqual([{ requestId, gameId: "fm-2023" }, 404]);
  expect([(await put(new Uint8Array([1, 2, 3]))).status, (await put(new Uint8Array(10 * 1024 * 1024 + 1))).status, (await put(PNG, "unknown")).status]).toEqual([400, 413, 404]);
  expect((await put(PNG)).ok).toBe(true);
  expect((await config()).snapshot).toBeNull();
  expect(new Uint8Array(await (await send(`/snapshot/${requestId}`, "GET")).arrayBuffer())).toEqual(PNG);

  const { testId } = await (await send(`/snapshot/${requestId}/test`, "POST", { gameId: "fm-2023", region: REGION })).json() as { testId: string };
  expect((await config()).test).toEqual({ testId, requestId, gameId: "fm-2023", region: REGION });
  expect((await send(`/tests/${testId}`, "GET")).status).toBe(404);
  const read = { version: 1, gameId: "fm-2023", sequence: 0, capturedAgoMs: 0, rows: forzaBoard() };
  expect((await send(`/tests/${testId}`, "PUT", read)).ok).toBe(true);
  expect(await (await send(`/tests/${testId}`, "GET")).json()).toEqual(read);

  await clock.runPromise(Effect.andThen(TestClock.adjust("5 minutes"), Effect.void));
  expect([(await send(`/snapshot/${requestId}`, "GET")).status, (await send(`/tests/${testId}`, "GET")).status]).toEqual([404, 404]);
  trust(false);
  expect((await send("/config", "GET")).status).toBe(403);
  await clock.dispose();
});
