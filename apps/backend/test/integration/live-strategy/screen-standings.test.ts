import { afterAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { answerEngineerQuery, readEngineerBrief } from "@raceiq/backend-core/live-strategy/engineer-queries";
import { LiveScreenStandings } from "@raceiq/backend-core/live-strategy/screen-standings/live";
import { ScreenStandingsService } from "@raceiq/backend-core/live-strategy/screen-standings/service";
import { LiveTelemetryPipeline, stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { CapturingDbAdapter, CapturingWsAdapter, NullSessionRecorderAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { parseForzaPacket } from "@raceiq/game-fm-2023/parser";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { createScreenStandingsRoutes } from "@raceiq/settings/server";
import type { ScreenRow, ScreenStandingsConfig, ScreenStandingsEditStatus, ScreenStandingsGame, ScreenStandingsSettings, ScreenStandingsStatus } from "@raceiq/shared/telemetry/live/screen-standings";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import { initServerGameAdapters } from "../../../src/games/init";
import { beginRequestAuthorization } from "../../../src/runtime/http-access";
import { closeScreenStandings, screenStandingsRoutes } from "../../../src/runtime/screen-standings";

initGameAdapters();
initServerGameAdapters();
afterAll(() => {
  closeScreenStandings();
  stopMaintenanceTasks();
});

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
const NEW_REGION = { x: 0.1, y: 0.2, width: 0.18, height: 0.27 };
const LABELS = { help: "Help", testing: "Testing", testEmpty: "Empty", testError: "Test error", reset: "Reset", cancel: "Cancel", save: "Save", saveError: "Save error" };

type Cells = Partial<Record<"position" | "name" | "gap" | "carNumber" | "penalty" | "pitStops", string>> & Pick<Partial<ScreenRow>, "gapColor" | "offLap" | "inPit" | "isPlayer">;
const row = ({ gapColor = null, offLap = null, inPit = null, isPlayer = null, ...cells }: Cells): ScreenRow => {
  const read = (text: string | undefined) => text === undefined ? null : { text, confidence: 0.95 };
  return { position: read(cells.position), name: read(cells.name), gap: read(cells.gap), carNumber: read(cells.carNumber), penalty: read(cells.penalty), pitStops: read(cells.pitStops), gapColor, offLap, inPit, isPlayer };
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
    settings: () => settings, saveRegions: (game, regions) => { settings[game] = { ...settings[game], ...regions }; }, runningGame: () => gameId, now: () => nowMs, runFork: (effect) => clock.runFork(effect),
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
  const post = async (rows: ScreenRow[], laps?: string, tire?: string) => (await send("/reads", "POST", { version: 1, gameId, sequence: sequence++, capturedAgoMs: 0, rows, lapCount: laps ? { text: laps, confidence: 0.95 } : null, tire: tire ? { text: tire, confidence: 0.95 } : null })).json() as Promise<{ capture: boolean }>;
  /** One read every 5 seconds, as the shell posts them. */
  const watch = async (...boards: ScreenRow[][]) => {
    for (const rows of boards) {
      for (let packet = 0; packet < 50; packet++) await drive();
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
  const startEdit = async (game = gameId) => (await (await send("/edit", "POST", { gameId: game, labels: LABELS })).json() as { editId: string }).editId;
  const report = async (editId: string, body: unknown) => (await send(`/edit/${editId}`, "PUT", body)).status;
  const editState = async (editId: string) => {
    const response = await send(`/edit/${editId}`, "GET");
    return response.ok ? await response.json() as ScreenStandingsEditStatus : response.status;
  };
  return { settings, startEdit, report, editState, app, clock, live, service, pipeline, drive, watch, post, ask, penalties, send, status, config, wait: (ms: number) => { nowMs += ms; }, trust: (value: boolean) => { isTrusted = value; } };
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
  await watch(...Array.from({ length: 16 }, (_, index) => forzaBoard(`+${(5 - index * 5 * 0.02).toFixed(1)}`)));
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

test("the engineer knows the stops made in Forza, and says nothing about them in AC Evo", async () => {
  const forza = await race("fm-2023", 9);
  const stops = ["0", "1", "2", "0"];
  const board = forzaBoard().map((entry, index) => ({ ...entry, pitStops: { text: stops[index]!, confidence: 0.95 } }));
  await forza.watch(board, board);
  expect([forza.ask("next").data.pitStops, forza.ask("behind").data.pitStops]).toEqual([1, 0]);
  expect(answerEngineerQuery(forza.pipeline.engineerSession, "get_race_status", {}, CONTEXT)).toMatchObject({ data: { pitStops: 2 } });

  const evo = await race("ac-evo", 4);
  await evo.watch(acEvoBoard, acEvoBoard, acEvoBoard);
  expect(evo.ask("next").data).not.toHaveProperty("pitStops");
});

test("the engineer knows which cars the AC Evo board shows in the pits", async () => {
  const { watch, ask } = await race("ac-evo", 4);
  const board = acEvoBoard.map((entry, index) => ({ ...entry, inPit: index === 1 }));
  await watch(board, board, board);
  expect([ask("next").data.inPit, ask("behind").data.inPit]).toEqual([true, false]);
});

test("the lap counter and the tire letter on screen give Forza a race length and a compound", async () => {
  const { post, drive, pipeline } = await race("fm-2023", 9);
  const status = () => answerEngineerQuery(pipeline.engineerSession, "get_race_status", {}, CONTEXT);
  await drive();
  expect(status()).toMatchObject({ data: { lap: 3, totalLaps: null, lapsRemaining: null } });
  for (let count = 0; count < 2; count++) {
    await drive();
    await post(forzaBoard(), "3/13", "M");
  }
  await drive();
  expect(status()).toMatchObject({ data: { lap: 3, totalLaps: 13, lapsRemaining: 11, tyreCompound: "medium" } });
});

test("practice on screen gives Forza a time left instead of an unreadable board", async () => {
  const { post, drive, status, config, pipeline } = await race("fm-2023", 9);
  await drive();
  for (let count = 0; count < 2; count++) {
    await drive();
    await config();
    await post([], "12:20 3");
  }
  await drive();
  expect((await status()).state).toBe("practice");
  expect(answerEngineerQuery(pipeline.engineerSession, "get_race_status", {}, CONTEXT)).toMatchObject({
    data: { sessionType: "practice", lap: 3, totalLaps: null, lapsRemaining: null, timeRemainingS: expect.any(Number) },
  });
});

test("the engineer says that a car on the board is out of the race", async () => {
  const { watch, ask } = await race("fm-2023", 9);
  const board = forzaBoard().map((entry) => entry.position?.text === "10" ? { ...entry, gap: { text: "DNF", confidence: 0.95 } } : entry);
  await watch(board, board);
  const behind = ask("behind");
  expect(behind.data).toMatchObject({ name: "DriverBehind34", position: 10, gapS: null, catch: null, didNotFinish: true });
  expect(behind.limitations.join(" ")).toContain("out of the race");
  expect(ask("next").data).not.toHaveProperty("didNotFinish");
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

test("E6: an edit that no desktop app answers fails after 15 seconds", async () => {
  const { startEdit, editState, report, config, clock } = await race("fm-2023", 9);
  const editId = await startEdit();
  await clock.runPromise(TestClock.adjust("14 seconds"));
  expect(await editState(editId)).toEqual({ state: "waiting" });
  await clock.runPromise(TestClock.adjust("1 second"));
  expect(await editState(editId)).toEqual({ state: "failed", problem: "unsupported" });
  expect((await config()).edit).toBeNull();
  expect(await report(editId, { state: "open" })).toBe(404);
  await clock.dispose();
});

test("an open edit lasts while the desktop app asks for the config, and is cancelled 10 seconds after the last time", async () => {
  const { startEdit, editState, report, config, clock } = await race("fm-2023", 9);
  const editId = await startEdit();
  await report(editId, { state: "open" });
  for (let asked = 0; asked < 3; asked++) {
    await clock.runPromise(TestClock.adjust("9 seconds"));
    expect((await config()).edit?.editId).toBe(editId);
  }
  await clock.runPromise(TestClock.adjust("9 seconds"));
  expect(await editState(editId)).toEqual({ state: "open" });
  await clock.runPromise(TestClock.adjust("1 second"));
  expect(await editState(editId)).toEqual({ state: "cancelled" });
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
  const { app, service, clock, watch, drive, send, config, startEdit, report } = await race("fm-2023", 9);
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
  let editId = "";
  expect(await newsAfter(async () => { editId = await startEdit(); })).toMatchObject({ isAskedAgain: true, edit: { editId } });
  expect(await newsAfter(() => report(editId, { state: "open" }))).toMatchObject({ isAskedAgain: true, edit: { editId } });
  expect(await newsAfter(() => send(`/edit/${editId}`, "DELETE"))).toMatchObject({ isAskedAgain: true, edit: null });
  expect(await newsAfter(() => clock.runPromise(TestClock.adjust("2 seconds")))).toMatchObject({ isAskedAgain: false });

  // A change between two held requests answers the next one at once.
  const { readRequest } = await config();
  editId = await startEdit();
  expect(await (await send(`/config?after=${readRequest}`, "GET")).json()).toMatchObject({ edit: { editId } });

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

test("an edit goes from the dashboard to the desktop app and back, and its result is kept for five minutes", async () => {
  const { startEdit, editState, report, send, config, clock, settings, trust } = await race("fm-2023", 9);
  const editId = await startEdit();
  expect((await config()).edit).toEqual({ editId, gameId: "fm-2023", region: REGION, labels: LABELS });
  expect(await editState(editId)).toEqual({ state: "waiting" });
  expect(await report(editId, { state: "open" })).toBe(204);
  expect(await editState(editId)).toEqual({ state: "open" });
  const lapRegion = { x: 0.74, y: 0.06, width: 0.07, height: 0.05 };
  const tireRegion = { x: 0.81, y: 0.94, width: 0.02, height: 0.04 };
  expect(await report(editId, { state: "saved", region: NEW_REGION, lapRegion, tireRegion })).toBe(204);
  expect(await editState(editId)).toEqual({ state: "saved" });
  expect(await config()).toMatchObject({ edit: null, region: NEW_REGION, lapRegion, tireRegion });
  expect(settings).toEqual({ "fm-2023": { enabled: true, region: NEW_REGION, lapRegion, tireRegion }, "ac-evo": { enabled: false, region: null } });
  expect([await report(editId, { state: "cancelled" }), (await send(`/edit/${editId}`, "DELETE")).status, await editState(editId)]).toEqual([404, 204, { state: "saved" }]);
  await clock.runPromise(TestClock.adjust("5 minutes"));
  expect([await editState(editId), (await send(`/edit/${editId}`, "DELETE")).status]).toEqual([404, 404]);
  trust(false);
  expect([(await send("/config", "GET")).status, (await send("/edit", "POST", { gameId: "fm-2023", labels: LABELS })).status]).toEqual([403, 403]);
  await clock.dispose();
});

test("cancelled and failed edits change no area, and bad requests are refused", async () => {
  const { startEdit, editState, report, send, settings, clock } = await race("fm-2023", 9);
  for (const result of [{ state: "cancelled" }, { state: "failed", problem: "window-not-found" }, { state: "failed", problem: "capture-failed" }]) {
    const editId = await startEdit();
    expect(await report(editId, result)).toBe(204);
    expect(await editState(editId)).toEqual(result as ScreenStandingsEditStatus);
  }
  const editId = await startEdit();
  for (const bad of [{ state: "waiting" }, { state: "failed", problem: "unsupported" }, { state: "saved" }, { state: "saved", region: { ...REGION, x: 0.9 } }]) expect(await report(editId, bad)).toBe(400);
  for (const labels of [{ ...LABELS, help: "" }, { ...LABELS, help: "x".repeat(301) }, { ...LABELS, extra: "x" }]) expect((await send("/edit", "POST", { gameId: "fm-2023", labels })).status).toBe(400);
  expect(await editState(editId)).toEqual({ state: "waiting" });
  expect(settings["fm-2023"].region).toEqual(REGION);
  await clock.dispose();
});

test("E4/E8: a second edit replaces the first, whose late save changes nothing", async () => {
  const { startEdit, editState, report, config, settings, send, clock } = await race("fm-2023", 9);
  const first = await startEdit();
  await report(first, { state: "open" });
  const second = await startEdit("ac-evo");
  expect((await config()).edit).toMatchObject({ editId: second, gameId: "ac-evo", region: null });
  expect([await editState(first), await report(first, { state: "saved", region: NEW_REGION }), (await send(`/edit/${first}`, "DELETE")).status]).toEqual([404, 404, 404]);
  expect(settings).toEqual({ "fm-2023": { enabled: true, region: REGION }, "ac-evo": { enabled: false, region: null } });
  expect(await editState(second)).toEqual({ state: "waiting" });
  await clock.dispose();
});

test("a saved area is stored alone, and an edit stays open while the settings cannot be stored", async () => {
  const settingsPath = join(resolveDataDir(), "settings.json");
  const original = loadSettings({ syncLaunchOnLogin: false });
  const local = async (path: string, method: string, body?: unknown) => {
    const request = new Request(`http://127.0.0.1:3117${ROUTE}${path}`, {
      method, headers: { host: "127.0.0.1:3117", ...(body !== undefined && { "content-type": "application/json" }) }, ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    beginRequestAuthorization(request, { port: 3117, requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 50_000 }) });
    return screenStandingsRoutes.fetch(request);
  };
  try {
    saveSettings({ ...original, language: "de", screenStandings: { "fm-2023": { enabled: true, region: null }, "ac-evo": { enabled: true, region: REGION } } });
    const before = readFileSync(settingsPath, "utf8");
    const { editId } = await (await local("/edit", "POST", { gameId: "fm-2023", labels: LABELS })).json() as { editId: string };
    await local(`/edit/${editId}`, "PUT", { state: "open" });
    writeFileSync(settingsPath, "{");
    expect((await local(`/edit/${editId}`, "PUT", { state: "saved", region: NEW_REGION })).status).toBe(500);
    expect(readFileSync(settingsPath, "utf8")).toBe("{");
    expect(await (await local(`/edit/${editId}`, "GET")).json()).toEqual({ state: "open" });

    writeFileSync(settingsPath, before);
    expect((await local(`/edit/${editId}`, "PUT", { state: "saved", region: NEW_REGION })).status).toBe(204);
    const expected = JSON.parse(before) as { screenStandings: ScreenStandingsSettings };
    expected.screenStandings["fm-2023"].region = NEW_REGION;
    expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual(expected);
  } finally {
    saveSettings(original);
  }
});
