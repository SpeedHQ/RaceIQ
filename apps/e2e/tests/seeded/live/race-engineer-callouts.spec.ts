import { expect, test, type Browser, type TestInfo } from "@playwright/test";
import { F1Recording } from "../../../support/race-engineer/f1-recording";
import { AskPanel, caughtUp, conversations, EngineerApp, okData, type RadioFrame, recordRadio } from "../../../support/race-engineer/harness";
import { SPEECH_MS_PER_CHARACTER } from "../../../support/race-engineer/speech-rate";
import { UdpFeed } from "../../../support/race-engineer/udp-feed";

test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });

// Between these times the engineer speaks about laps and gaps, then the spotter calls a car on the right.
const FROM_S = 237;
const ASK_S = 246;
const UNTIL_S = 262;
const ANSWER = ["The car ahead is a tenth quicker through the first sector and the stadium, but you are quicker on the straights.", "Stay close through the last corner, because that is where you can use the tow down to the first braking zone.", "The car behind is still within a second, so keep the inside covered into the first corner of the next lap."];

const race = new F1Recording("f1-2025-2026-04-22T11-42-43-029Z.bin.gz");
const at = (timeS: number) => race.find((_, frame) => frame.timeS >= timeS);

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

/** Callouts sent to a radio, without the part of the ID that names this session. Their wording varies with the session. */
function callouts(frames: readonly RadioFrame[]): string[] {
  return frames.flatMap(({ sent, message }) => sent || message.type !== "live-engineer-voice-line" ? [] : [String(message.deliveryId).split("/").slice(3).join("/")]);
}

interface Played { kind: "callout" | "answer"; id: string; from: number; to: number }

/** What the page itself reported playing, and until when, as positions in its message log. */
function played(frames: readonly RadioFrame[]): Played[] {
  const lines: Played[] = [];
  const end = (id: string, to: number) => { for (const line of lines) if (line.id === id && line.to === Infinity) line.to = to; };
  frames.forEach(({ sent, message }, index) => {
    const kind = message.type === "live-engineer-delivery-status" ? "callout" : "answer";
    const id = String(message.deliveryId ?? message.speechId);
    if (sent && message.status === "started") lines.push({ kind, id, from: index, to: Infinity });
    else if (sent || (message.type === "race-engineer-speech" && message.action === "stop")) end(id, index);
  });
  return lines;
}

test("S2 S13 a question changes no callout, never talks over one, and the radio window can close at any time", async ({ browser }, info) => {
  test.setTimeout(180_000);
  let radio: RadioFrame[] = [];
  const replays: Replay[] = [];
  const context = await browser.newContext();
  try {
    replays.push(...await Promise.all([
      startReplay(browser, info, "quiet"),
      startReplay(browser, info, "asked"),
      startReplay(browser, info, "radio-window", async (app) => {
        // The first radio to connect is the one that speaks.
        const page = await context.newPage();
        radio = recordRadio(page);
        const connected = page.waitForEvent("websocket", (socket) => socket.url().includes("radio=1"));
        await page.goto(`${app.server.url}/radio`, { waitUntil: "domcontentloaded" });
        await connected;
      }),
    ]));
    const [quiet, asked, window] = replays as [Replay, Replay, Replay];
    const closing = expect.poll(() => {
      const lines = played(radio);
      return lines.some(({ kind }) => kind === "answer") && lines.some(({ kind, to }) => kind === "callout" && to === Infinity);
    }, { timeout: 60_000, intervals: [20] }).toBe(true).then(async () => {
      const inDashboard = window.dashboard.frames.length;
      await context.close();
      return inDashboard;
    });
    const [closedAt] = await Promise.all([closing, replay(quiet, null), replay(asked, "Where can I pass?"), replay(window, "Where can I pass?")]);
    for (const { dashboard } of [asked, window]) await expect(dashboard.status).toHaveText("Answered", { timeout: 40_000 });

    const expected = callouts(quiet.dashboard.frames);
    expect(expected.some((id) => id.startsWith("car-right"))).toBe(true);
    expect(expected.some((id) => id.includes("race-engineer"))).toBe(true);
    expect(callouts(asked.dashboard.frames)).toEqual(expected);
    expect([...callouts(radio), ...callouts(window.dashboard.frames)]).toEqual(expected);

    const lines = played(asked.dashboard.frames);
    const answers = lines.filter(({ kind }) => kind === "answer");
    for (const callout of lines.filter(({ kind }) => kind === "callout")) {
      expect(answers.filter(({ from, to }) => from < callout.to && callout.from < to)).toEqual([]);
    }
    // Every sentence was heard to its end once, so a cut one started over instead of going on.
    const { frames } = asked.dashboard;
    const whole = answers.filter(({ to }) => frames[to]?.message.status === "finished");
    expect(answers.length).toBeGreaterThan(whole.length);
    expect(whole).toHaveLength(1 + ANSWER.length);
    whole.slice(1).forEach(({ from, to }, index) => {
      expect(frames[to]!.at - frames[from]!.at).toBeGreaterThan(ANSWER[index]!.length * SPEECH_MS_PER_CHARACTER - 300);
    });

    const after = window.dashboard.frames.slice(closedAt);
    expect(after.some(({ message }) => message.type === "live-engineer-callout-active" && message.active === false)).toBe(true);
    expect(after.some(({ message }) => message.type === "race-engineer-speech" && message.action === "play")).toBe(false);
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
