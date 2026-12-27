import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { F1_HEADER_SIZE, F1_PACKET_IDS } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { readUdpDump } from "@raceiq/test-support/recordings/udp";
import { lastUserText, systemPrompt, toolResults } from "../../../support/fake-model";
import { F1Recording, recordingPath, type RawFrame } from "../../../support/race-engineer/f1-recording";
import { AskPanel, caughtUp, CHECKING_LINES, conversations, EngineerApp, okData, TIMEOUT_LINE } from "../../../support/race-engineer/harness";
import { heard } from "../../../support/race-engineer/radio-audio";
import { UdpFeed } from "../../../support/race-engineer/udp-feed";

// Every expected number is read from the game's own bytes. See the scenario table in apps/e2e/README.md.
test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });
test.describe.configure({ mode: "serial", timeout: 180_000 });

const FAST = 5;
// Datagrams of a Forza race: the green light, and a moment later in the first lap.
const FORZA_RACE_START = 8_127;
const FORZA_FRAME = 9_500;
// Recordings are downloaded after CI lists the tests, so nothing may read them while the file loads.
let race: F1Recording;
let raceUid: bigint;
const lapStart = (lap: number) => race.find((data) => data.lap === lap);
const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

let app: EngineerApp;
let page: Page;
let panel: AskPanel;
let feed: UdpFeed;

test.beforeAll(async ({ browser }, info) => {
  race = new F1Recording("f1-2025-2026-04-22T11-42-43-029Z.bin.gz");
  raceUid = race.frames[0]!.sessionUid;
  app = await EngineerApp.start("answers", info.outputPath("answers"));
  page = await browser.newPage();
  panel = new AskPanel(app, page);
  feed = new UdpFeed(race, app.server.udpPort);
});

test.afterAll(async () => {
  feed?.close();
  await page?.close();
  await app?.stop();
});

/** Plays the race on to a moment and waits until the app is there too. */
async function driveTo(lap: number, currentLapS: number, speed = FAST) {
  const frame = race.find((data) => data.lap === lap && data.currentLapS >= currentLapS);
  await feed.driveTo(race.range(frame), speed);
  await caughtUp(panel, race.lapData(frame));
  return frame;
}

test("S4 S11 questions without a session, without a speech model, with the radio off, without a provider and with a failing one say what is wrong", async () => {
  await panel.open();
  await panel.type("How far ahead is the next car?");
  await expect(panel.alert).toHaveText("There is no live session. Start driving, then ask again.");
  expect(app.model.calls).toEqual([]);

  // This app has no speech model: talking offers the download, and typing needs none.
  await panel.panel.getByRole("button", { name: "Start voice" }).click();
  await expect(panel.panel.getByText("Not installed")).toBeVisible();
  await expect(panel.panel.getByRole("button", { name: "Install speech model" })).toBeVisible();
  await panel.panel.getByRole("button", { name: "Cancel", exact: true }).click();

  await driveTo(1, 40);
  app.reply(() => ({ text: "The radio is off." }));
  await panel.type("Can you hear me?");
  await expect(panel.answer).toHaveText("The radio is off.");
  await expect(panel.status).toHaveText("Answered");
  expect(heard(panel.audio, app.speechLog)).toEqual([]);

  await app.saveSettings({ radioSpotterEnabled: true, radioRaceEngineerEnabled: true, chatProvider: "" });
  await panel.open();
  const before = app.model.calls.length;
  await panel.type("Who is ahead?");
  await expect(panel.alert).toHaveText("No AI provider is set up. Choose one so the Race Engineer can answer.");
  await expect(panel.panel.getByRole("button", { name: "Open Race Engineer settings" })).toBeVisible();
  expect(app.model.calls).toHaveLength(before);

  await app.saveSettings({ chatProvider: "openai-compatible" });
  for (const reply of [{ errorStatus: 500 }, { text: "" }]) {
    app.reply(() => reply);
    await panel.type("Who is behind?");
    await expect(panel.alert).toHaveText("The AI provider couldn’t answer. Try again, or check the provider in settings.", { timeout: 20_000 });
    app.reply(() => ({ text: "Back again." }));
    await panel.type("And now?");
    await expect(panel.answer).toHaveText("Back again.");
    await expect(panel.status).toHaveText("Answered", { timeout: 20_000 });
  }
});

test("S1 S9 the acknowledgement plays before a slow model answers, and a long answer stops at three sentences", async () => {
  const before = app.model.calls.length;
  app.reply(() => ({ thinkingMs: 3_000, text: Array.from({ length: 10 }, (_, index) => `Sentence number ${index + 1}. `).join("") }));
  const askedAt = Date.now();
  await panel.type("What is the gap?");
  await expect(panel.status).toHaveText("Checking");
  await expect(panel.answer).toHaveText("Sentence number 1. Sentence number 2. Sentence number 3.");
  await expect(panel.status).toHaveText("Answered", { timeout: 20_000 });
  const [call] = app.model.calls.slice(before);
  const spoken = () => heard(panel.audio, app.speechLog).filter(({ startedAt }) => startedAt >= askedAt);
  await expect.poll(() => spoken().length).toBe(4);
  const [acknowledgement, first] = spoken();
  expect(acknowledgement!.startedAt).toBeLessThan(call!.receivedAt + 3_000);
  expect(first!.startedAt).toBeGreaterThan(call!.receivedAt + 3_000);
});

test("S3 a second question replaces the first", async () => {
  app.reply((call) => lastUserText(call) === "First question" ? { thinkingMs: 4_000, text: "First answer." } : { text: "Second answer." });
  const before = app.model.calls.length;
  let releaseReply = () => {};
  const replyReleased = new Promise<void>((done) => { releaseReply = done; });
  const isAsk = (url: URL) => url.pathname === "/api/race-engineer/ask";
  await page.route(isAsk, async (route) => {
    const response = await route.fetch();
    await replyReleased;
    await route.fulfill({ response });
  }, { times: 1 });
  await panel.type("First question");
  await expect.poll(() => app.model.calls.length).toBe(before + 1);
  await panel.question.fill("Second question");
  releaseReply();
  await panel.panel.getByRole("button", { name: "Ask", exact: true }).click();
  await expect.poll(() => app.model.calls[before]!.cancelledAt).not.toBeNull();
  await expect(panel.answer).toHaveText("Second answer.");
  await expect(panel.status).toHaveText("Answered");
  expect(conversations(panel.frames).some(({ answer }) => answer.includes("First answer"))).toBe(false);
});

test("S10 his own model answers instead of AI Chat's, and three slow answers bring up a warning", async () => {
  await app.saveSettings({ raceEngineerProvider: "openai-compatible", raceEngineerModel: "engineer" });
  const before = app.model.calls.length;
  for (let number = 1; number <= 3; number++) {
    app.reply(() => ({ thinkingMs: 6_300, text: `Slow answer ${number}.` }));
    await panel.type(`Slow question ${number}`);
    await expect(panel.answer).toHaveText(`Slow answer ${number}.`, { timeout: 15_000 });
  }
  expect(app.model.calls.slice(before).map(({ request }) => request.model)).toEqual(["engineer", "engineer", "engineer"]);
  await expect.poll(() => conversations(panel.frames).at(-1)?.modelSlow).toBe(true);
  await panel.openSettings();
  await expect(page.getByText("Recent answers were slow. Choose a faster model.")).toBeVisible();
  await app.saveSettings({ raceEngineerProvider: "", raceEngineerModel: "" });
  await panel.open();
});

test("S6 S14 one lap is not enough to compare, and a lap that just began says so while the last one can be read", async () => {
  expect(await panel.askTool("get_section_time", { section: "sector 1" })).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/fewer than two/i) });
  expect(await panel.askTool("get_car_dynamics", { laps: "last" })).toMatchObject({ status: "unavailable" });

  const line = lapStart(3);
  await feed.driveTo(race.range(line), FAST);
  await caughtUp(panel, race.lapData(line));
  // The first metres are all there is, and the answer has to say so.
  const started = await panel.askTool("get_lap_trace", { lap: "current", channels: ["motion.speed"] });
  expect(started).toMatchObject({ status: "ok", data: { lap: 3 }, limitations: [expect.any(String)] });
  const { channels: [speed] } = okData(await panel.askTool("get_lap_trace", { lap: 2, channels: ["motion.speed"] }));
  const recorded = race.lapFrames(raceUid, 2).map((frame) => race.carBytes(frame, F1_PACKET_IDS.CAR_TELEMETRY, 60).readUInt16LE(0) / 3.6);
  expect(speed!.max).toBeCloseTo(Math.max(...recorded), 1);
  expect(speed!.min).toBeCloseTo(Math.min(...recorded), 1);
  expect(speed!.mean).toBeCloseTo(mean(recorded), 1);
});

test("S1 S7 S8 S12 S13 S14 answers match the game's own bytes", async () => {
  const frame = await driveTo(5, 30);
  const player = race.lapData(frame);
  const laps = [2, 3, 4, 5].map((lap) => ({ start: lapStart(lap), lap: lap - 1, data: race.lapData(lapStart(lap)) }));

  expect(okData(await panel.askTool("get_race_status"))).toMatchObject({ position: player.position, lap: player.lap, totalLaps: 5, lapsRemaining: 1, inPit: false, sessionType: "race" });

  const ahead = race.carAt(frame, player.position - 1)!;
  const gapsAtLine = laps.map(({ start }) => race.gapToCarAheadS(start, race.lapData(start, ahead.car).position));
  const gains = gapsAtLine.slice(1).map((gap, index) => gapsAtLine[index]! - gap);
  expect(okData(await panel.askTool("get_gaps", { target: "next" }))).toMatchObject({
    position: ahead.data.position, relation: "ahead", gapS: expect.closeTo(player.gapToAheadS, 2), lastLapS: expect.closeTo(ahead.data.lastLapS, 2),
    catch: { state: "not-closing", gainSPerLap: expect.closeTo(mean(gains), 2), laps: null },
  });
  expect(race.carAt(frame, player.position + 1)).toBeNull();
  expect(await panel.askTool("get_gaps", { target: "behind" })).toMatchObject({ status: "unavailable" });
  expect(await panel.askTool("get_gaps", { target: "Player" })).toMatchObject({ status: "ambiguous", options: [expect.stringContaining("P1"), expect.stringContaining("P2")] });

  const valid = laps.slice(1).map(({ data }) => data.lastLapS);
  expect(okData(await panel.askTool("get_pace"))).toMatchObject({
    averageLapS: expect.closeTo(mean(valid), 2), bestLapS: expect.closeTo(Math.min(...valid), 2),
    recentLaps: laps.map(({ lap, data }) => ({ lap, timeS: expect.closeTo(data.lastLapS, 2), valid: lap > 1 })),
  });

  const bias = race.carBytes(frame, F1_PACKET_IDS.CAR_STATUS, 55).readUInt8(3);
  expect(okData(await panel.askTool("get_session_data", { search: "brake bias" })).values).toContainEqual({ name: "brakes.brake-bias", state: "ok", unit: "%", value: bias });
  const everything = okData(await panel.askTool("get_session_data", { search: "tyre car lap position speed" }));
  expect(everything.values.length).toBeLessThanOrEqual(20);
  expect(everything.otherNames.length).toBeLessThanOrEqual(40);

  const history = okData(await panel.askTool("get_session_history", { kind: "laps" }));
  expect(history.rows.slice(0, 4)).toEqual(laps.map(({ lap, data }) => expect.objectContaining({ lap, timeS: expect.closeTo(data.lastLapS, 2) })));
  expect(okData(await panel.askTool("get_session_history", { kind: "positions" })).rows).toEqual(laps.map(({ lap, start }) => {
    const finish = race.lapFrames(raceUid, lap).at(-1)!;
    return expect.objectContaining({ lap, position: race.lapData(finish.index < start.index ? finish : start).position });
  }));
  expect(okData(await panel.askTool("get_session_history", { kind: "stints" })).rows).toEqual([expect.objectContaining({ stint: 1, firstLap: 1, laps: 4 })]);
  const passed = race.find((data) => data.position === 2);
  const lost = race.find((data) => data.position === 3, passed);
  for (const [change, position] of [[passed, 2], [lost, 3]] as const) {
    const { lap } = race.lapData(change);
    const events = okData(await panel.askTool("get_session_history", { kind: "events", fromLap: lap, toLap: lap })).rows;
    expect(events).toContainEqual(expect.objectContaining({ event: "position-changed", position, lap, sessionTimeS: expect.closeTo(change.timeS, 0) }));
  }

  const trace = okData(await panel.askTool("get_lap_trace", { lap: "current", channels: ["motion.speed"] }));
  const current = race.lapFrames(raceUid, 5).filter(({ index }) => index <= frame.index);
  const samples = trace.channels[0]!.samples;
  expect(trace).toMatchObject({ lap: 5 });
  expect(samples.at(-1)!.timeS).toBeGreaterThan(29);
  const speedAt = (at: RawFrame) => race.carBytes(at, F1_PACKET_IDS.CAR_TELEMETRY, 60).readUInt16LE(0) / 3.6;
  for (const { timeS, distanceM, value } of samples) {
    const matches = current.some((raw) => {
      const data = race.lapData(raw);
      if (Math.abs(data.currentLapS - timeS) > 0.001 || Math.abs(data.lapDistanceM - distanceM) > 0.1) return false;
      // The game sends speed after lap data, so a frame can still carry the speed of the one before it.
      return [raw, race.frames[race.frames.indexOf(raw) - 1]!].some((at) => Math.abs(speedAt(at) - value) < 0.01);
    });
    expect(matches, `${value} m/s at ${timeS} s, ${distanceM} m`).toBe(true);
  }
});

test("S16 S17 a corner against a rival matches both cars' own distances", async () => {
  const { segments } = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../../../packages/shared/data/tracks/f1-2025/mexico-city-segments.json"), "utf8")) as { segments: { key: string; startFrac: number; endFrac: number }[] };
  const trackLengthM = race.latest(lapStart(2), F1_PACKET_IDS.SESSION).readUInt16LE(F1_HEADER_SIZE + 4);
  const now = race.find((data) => data.lap === 5 && data.currentLapS >= 30);
  const ahead = race.carAt(now, race.lapData(now).position - 1)!;
  const secondsIn = (key: string, car?: number) => {
    const { startFrac, endFrac } = segments.find((segment) => segment.key === key)!;
    const lap = race.lapFrames(raceUid, 4, car).map((frame) => race.lapData(frame, car));
    const timeAt = (distanceM: number) => {
      const next = lap.findIndex(({ lapDistanceM }) => lapDistanceM >= distanceM);
      const [before, after] = [lap[next - 1]!, lap[next]!];
      return before.currentLapS + ((distanceM - before.lapDistanceM) / (after.lapDistanceM - before.lapDistanceM)) * (after.currentLapS - before.currentLapS);
    };
    return timeAt(endFrac * trackLengthM) - timeAt(startFrac * trackLengthM);
  };
  for (const [turn, key] of [["turn 1", "t1"], ["turn 4", "t4"], ["turn 12", "t12"]] as const) {
    const { sections: [row, ...others], ...compared } = okData(await panel.askTool("compare_section", { target: "next", section: turn, lap: "last" }));
    expect(others).toEqual([]);
    expect(compared).toMatchObject({ carId: String(ahead.car), compared: "last", playerLap: 4, rivalLap: 4 });
    const [playerS, rivalS] = [secondsIn(key), secondsIn(key, ahead.car)];
    // RaceIQ's map is 5 m shorter than the game's lap, which moves a corner for both cars alike.
    expect(Math.abs(row!.playerS - playerS), turn).toBeLessThan(0.1);
    expect(Math.abs(row!.rivalS - rivalS), turn).toBeLessThan(0.1);
    // The game refreshes other cars a frame or two late, so three frames is as exact as the recording gets.
    expect(Math.abs(row!.lossS - (playerS - rivalS)), turn).toBeLessThan(0.05);
    for (const speed of [row!.playerMinSpeedKmh, row!.rivalMinSpeedKmh]) expect(speed, turn).toBeGreaterThan(30);
  }
  const { sections } = okData(await panel.askTool("compare_section"));
  expect(sections).toHaveLength(3);
  expect(sections.map(({ lossS }) => lossS)).toEqual(sections.map(({ lossS }) => lossS).toSorted((a, b) => b - a));
});

test("S5 S6 S15 sector losses rank as the game timed them, unknown corners are asked about, and balance names corner and phase", async () => {
  const sectors = [2, 3, 4].map((lap) => {
    const last = race.lapData(race.lapFrames(raceUid, lap).at(-1)!);
    const { lastLapS } = race.lapData(lapStart(lap + 1));
    return [last.sector1S, last.sector2S, lastLapS - last.sector1S - last.sector2S];
  });
  const expected = [0, 1, 2].map((sector) => {
    const times = sectors.map((lap) => lap[sector]!);
    return { averageS: mean(times), referenceS: Math.min(...times), lastS: times.at(-1)!, lossS: mean(times) - Math.min(...times) };
  });
  const measured = [];
  for (const sector of [1, 2, 3]) {
    const [row, ...others] = okData(await panel.askTool("get_section_time", { section: `sector ${sector}` }));
    expect(others).toEqual([]);
    measured.push(row!);
  }
  const close = ({ averageS, referenceS, lastS, lossS }: (typeof expected)[number]) => ({
    averageS: expect.closeTo(averageS, 2), referenceS: expect.closeTo(referenceS, 2), lastS: expect.closeTo(lastS, 2), lossS: expect.closeTo(lossS, 2), lapsMeasured: 3, brakeLaterM: null, throttleLaterM: null,
  });
  expect(measured).toEqual(expected.map((row) => expect.objectContaining(close(row))));
  const ranked = okData(await panel.askTool("get_section_time"));
  expect(ranked.length).toBeGreaterThan(1);
  expect(ranked.map(({ lossS }) => lossS)).toEqual(ranked.map(({ lossS }) => lossS).toSorted((a, b) => b - a));

  const unknown = await panel.askTool("get_section_time", { section: "the chicane of doom" });
  expect(unknown.status).toBe("ambiguous");

  const dynamics = okData(await panel.askTool("get_car_dynamics", { laps: "last" }));
  const cornersOfTrack = systemPrompt(app.model.calls.at(-1)!);
  expect(dynamics.corners.length).toBeGreaterThan(0);
  const lapG = race.lapFrames(raceUid, 4).map((frame) => race.carBytes(frame, F1_PACKET_IDS.MOTION, 60).readFloatLE(36));
  for (const { section, phase, metrics } of dynamics.corners) {
    // A named corner comes with its number here, and without it in the list of sections.
    expect(cornersOfTrack).toContain(`"${section.replace(/ \(\d+\)$/, "")}"`);
    expect(["entry", "middle", "exit"]).toContain(phase);
    expect(Math.abs(metrics.lateralG!.max)).toBeLessThanOrEqual(Math.max(...lapG.map(Math.abs)) + 0.01);
  }
});

test("S4 a model that stalls times out, and callouts go on", async () => {
  app.reply(() => ({ thinkingMs: 25_000, text: "Too late." }));
  await panel.type("Are you there?");
  await expect(panel.alert).toHaveText("The answer took too long. Try again, or choose a faster model.", { timeout: 20_000 });
  panel.audio.length = 0;
  await feed.driveTo(race.range(race.find((data) => data.lap === 5 && data.currentLapS > 75)), 3);
  const engineerLines = [...CHECKING_LINES, TIMEOUT_LINE];
  await expect.poll(() => heard(panel.audio, app.speechLog).some(({ text }) => !engineerLines.includes(text))).toBe(true);
});

test("S3 S8 a new session cancels the question; qualifying has no gaps", async () => {
  const qualifying = new F1Recording("f1-2025-2026-04-09T21-34-10-190Z.bin.gz");
  const frame = qualifying.find((data) => data.currentLapS > 82);
  const range = qualifying.range(frame);
  app.reply(() => ({ thinkingMs: 12_000, text: "Old session." }));
  await panel.type("Still the race?");
  await expect(panel.status).toHaveText("Checking");
  feed.close();
  feed = new UdpFeed(qualifying, app.server.udpPort);
  const driving = feed.driveTo(range, FAST);
  await expect(panel.alert).toHaveText("The session changed before the answer was ready. Ask again.");
  await driving;
  await caughtUp(panel, qualifying.lapData(frame));
  const player = qualifying.lapData(frame);
  const ahead = qualifying.carAt(frame, player.position - 1)!;
  expect(okData(await panel.askTool("get_race_status"))).toMatchObject({ position: player.position, sessionType: "one-shot-qualifying" });
  expect(okData(await panel.askTool("get_gaps", { target: "next" }))).toMatchObject({
    position: ahead.data.position, relation: "ahead", gapS: null, bestLapS: null, bestLapDeltaS: null,
  });
});

test("S8 S12 a game without rival data says so and still reads the car", async () => {
  feed.close();
  const datagrams = readUdpDump(recordingPath("fm-2023-with-pitting.bin.gz"));
  feed = new UdpFeed({ datagrams, timeS: (datagram) => datagram.readUInt32LE(4) / 1000 }, app.server.udpPort, FORZA_RACE_START);
  await feed.driveTo([FORZA_FRAME, FORZA_FRAME], FAST);
  const frame = datagrams[FORZA_FRAME]!;
  await caughtUp(panel, { lap: frame.readUInt16LE(300), currentLapS: frame.readFloatLE(292) });
  expect(await panel.askTool("get_gaps", { target: "next" })).toMatchObject({ status: "unavailable", reason: expect.any(String) });
  expect(await panel.askTool("compare_section", { target: "next" })).toMatchObject({ status: "unavailable", reason: expect.any(String) });
  expect(okData(await panel.askTool("get_race_status"))).toMatchObject({ position: frame.readUInt8(302) });
  const { values } = okData(await panel.askTool("get_session_data", { channels: ["motion.speed"] }));
  expect(values).toEqual([expect.objectContaining({ state: "ok", value: expect.closeTo(frame.readFloatLE(244), 1) })]);
});
