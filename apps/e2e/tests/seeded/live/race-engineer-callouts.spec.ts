import { expect, test, type Browser, type TestInfo } from "@playwright/test";
import { F1Recording } from "../../../support/race-engineer/f1-recording";
import { AskPanel, caughtUp, CHECKING_LINES, conversations, EngineerApp, okData } from "../../../support/race-engineer/harness";
import { type AudioPacket, heard, type Heard, recordAudio } from "../../../support/race-engineer/radio-audio";
import { SPEECH_MS_PER_CHARACTER } from "../../../support/race-engineer/speech-rate";
import { UdpFeed } from "../../../support/race-engineer/udp-feed";

test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });

// Between these times the engineer speaks about laps and gaps, then the spotter calls a car on the right.
const FROM_S = 237;
const ASK_S = 246;
const UNTIL_S = 262;
const ANSWER = ["The car ahead is a tenth quicker through the first sector and the stadium, but you are quicker on the straights.", "Stay close through the last corner, because that is where you can use the tow down to the first braking zone.", "The car behind is still within a second, so keep the inside covered into the first corner of the next lap."];

let race: F1Recording;
const at = (timeS: number) => race.find((_, frame) => frame.timeS >= timeS);

test.beforeAll(() => {
  race = new F1Recording("f1-2025-2026-04-22T11-42-43-029Z.bin.gz");
});

interface Replay {
  app: EngineerApp;
  feed: UdpFeed;
  dashboard: AskPanel;
  close: () => Promise<void>;
}

async function startReplay(browser: Browser, info: TestInfo, name: string, beforeDashboard: (app: EngineerApp) => Promise<void> = async () => {}): Promise<Replay> {
  const app = await EngineerApp.start(name, info.outputPath(name));
  await app.saveSettings({ radioSpotterEnabled: true, radioRaceEngineerEnabled: true });
  app.reply(() => ({ text: ANSWER.join(" "), chunkMs: 1 }));
  await beforeDashboard(app);
  const page = await browser.newPage();
  const dashboard = new AskPanel(app, page);
  await dashboard.open();
  const feed = new UdpFeed(race, app.server.udpPort, race.range(at(FROM_S))[0]);
  return { app, feed, dashboard, close: async () => { feed.close(); await page.close(); await app.stop(); } };
}

/** Drives the whole window in real time, asking on the way. Returns when the question was, or would have been, asked. */
async function replay({ feed, dashboard }: Replay, question: string | null): Promise<number> {
  await feed.driveTo(race.range(at(ASK_S)));
  const askedAt = Date.now();
  if (question) await dashboard.type(question);
  await feed.driveTo(race.range(at(UNTIL_S)));
  return askedAt;
}

const engineerLines = [...CHECKING_LINES, ...ANSWER];
const isAnswer = ({ text }: Heard): boolean => engineerLines.includes(text);
/**
 * The callouts from the question on. The radio drops a pace update that comes while a line is still being spoken, so
 * which of the lap lines before the question are heard depends on milliseconds in each session.
 */
const calloutsSince = (askedAt: number, lines: readonly Heard[]): Heard[] => lines.filter((line) => line.startedAt >= askedAt && !isAnswer(line));

/** The wording of a callout varies with the session, but not what it is about. */
const subject = ({ text }: Heard): string => text.includes("closing") ? "closing" : text;

test("S2 S13 a question changes no callout, never talks over one, and the page playing the radio can close at any time", async ({ browser }, info) => {
  test.setTimeout(180_000);
  let radio: AudioPacket[] = [];
  const replays: Replay[] = [];
  const context = await browser.newContext();
  try {
    replays.push(...await Promise.all([
      startReplay(browser, info, "quiet"),
      startReplay(browser, info, "asked"),
      startReplay(browser, info, "radio-window", async (app) => {
        // The first page to connect is the one that plays the radio.
        const page = await context.newPage();
        radio = recordAudio(page);
        const accepted = page.waitForEvent("websocket", (socket) => socket.url().includes("/audio")).then((socket) => socket.waitForEvent("framereceived"));
        await page.goto(`${app.server.url}/live`, { waitUntil: "domcontentloaded" });
        await accepted;
      }),
    ]));
    const [quiet, asked, window] = replays as [Replay, Replay, Replay];
    const closing = expect.poll(() => heard(radio, window.app.speechLog).at(-1)?.text, { timeout: 60_000, intervals: [20] }).toBe(ANSWER[0]).then(() => context.close());
    const [notAskedAt, askedAt] = await Promise.all([replay(quiet, null), replay(asked, "Where can I pass?"), replay(window, "Where can I pass?"), closing]);
    for (const { dashboard } of [asked, window]) await expect(dashboard.status).toHaveText("Answered", { timeout: 40_000 });

    const lines = heard(asked.dashboard.audio, asked.app.speechLog);
    const expected = calloutsSince(notAskedAt, heard(quiet.dashboard.audio, quiet.app.speechLog));
    expect(expected.some(({ text }) => /right/i.test(text))).toBe(true);
    expect(expected.length).toBeGreaterThan(1);
    expect(calloutsSince(askedAt, lines).map(subject)).toEqual(expected.map(subject));

    // Every sentence was heard to its end once, so one that a callout cut started over instead of going on. A cut can
    // fall just before the end, so what follows a hearing tells a cut one from a whole one, not its length.
    const isRestarted = ({ text }: Heard, index: number) => lines.slice(index + 1).some((later) => later.text === text);
    const answers = lines.filter((line, index) => ANSWER.includes(line.text) && !isRestarted(line, index));
    expect(answers.map(({ text }) => text)).toEqual(ANSWER);
    for (const { text, ms } of answers) expect(ms, text).toBeGreaterThan(text.length * SPEECH_MS_PER_CHARACTER - 300);
    for (const [index, line] of lines.entries()) {
      if (ANSWER.includes(line.text) && isRestarted(line, index)) expect(isAnswer(lines[index + 1]!), `${line.text} was cut by a callout`).toBe(false);
    }
    expect(lines.filter(isAnswer).length).toBeGreaterThan(1 + ANSWER.length);

    // The dashboard takes the radio over, and the answer goes on there.
    expect(heard(window.dashboard.audio, window.app.speechLog).at(-1)?.text).toBe(ANSWER.at(-1));
    expect(conversations(window.dashboard.frames).at(-1)).toMatchObject({ phase: "idle", error: null, answer: ANSWER.join(" ") });

    await caughtUp(quiet.dashboard, race.lapData(at(UNTIL_S)));
    const history = await quiet.dashboard.askTool("get_session_history", { kind: "positions" });
    expect(okData(history).rows).toEqual([expect.objectContaining({ lap: 3 })]);
    expect(history).toMatchObject({ limitations: [expect.stringMatching(/lap 3|joined|before/i)] });
  } finally {
    await context.close();
    for (const started of replays) await started.close();
  }
});
