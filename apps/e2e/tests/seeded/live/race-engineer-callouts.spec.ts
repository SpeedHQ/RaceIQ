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

/** Drives the whole window in real time, asking on the way. */
async function replay({ feed, dashboard }: Replay, question: string | null): Promise<void> {
  await feed.driveTo(race.range(at(ASK_S)));
  if (question) await dashboard.type(question);
  await feed.driveTo(race.range(at(UNTIL_S)));
}

const engineerLines = [...CHECKING_LINES, ...ANSWER];
const isAnswer = ({ text }: Heard): boolean => engineerLines.includes(text);
const callouts = (lines: readonly Heard[]): Heard[] => lines.filter((line) => !isAnswer(line));

/** The wording of a callout varies with the session, but not what it is about. */
const SUBJECTS = ["faster that lap", "one twenty flat", "closing"];
const subject = ({ text }: Heard): string => SUBJECTS.find((about) => text.includes(about)) ?? text;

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
        const connected = page.waitForEvent("websocket", (socket) => socket.url().includes("/audio"));
        await page.goto(`${app.server.url}/live`, { waitUntil: "domcontentloaded" });
        await connected;
      }),
    ]));
    const [quiet, asked, window] = replays as [Replay, Replay, Replay];
    const closing = expect.poll(() => heard(radio, window.app.speechLog).at(-1)?.text, { timeout: 60_000, intervals: [20] }).toBe(ANSWER[0]).then(() => context.close());
    await Promise.all([closing, replay(quiet, null), replay(asked, "Where can I pass?"), replay(window, "Where can I pass?")]);
    for (const { dashboard } of [asked, window]) await expect(dashboard.status).toHaveText("Answered", { timeout: 40_000 });

    const lines = heard(asked.dashboard.audio, asked.app.speechLog);
    const expected = callouts(heard(quiet.dashboard.audio, quiet.app.speechLog));
    expect(expected.some(({ text }) => /right/i.test(text))).toBe(true);
    expect(expected.length).toBeGreaterThan(1);
    expect(callouts(lines).map(subject)).toEqual(expected.map(subject));

    // Every sentence was heard to its end once, so a cut one started over instead of going on.
    const answers = lines.filter(({ text }) => ANSWER.includes(text));
    const whole = answers.filter(({ text, ms }) => ms > text.length * SPEECH_MS_PER_CHARACTER - 300);
    expect(whole.map(({ text }) => text)).toEqual(ANSWER);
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
