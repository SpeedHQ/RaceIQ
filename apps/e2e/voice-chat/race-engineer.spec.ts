import { expect, test, type APIRequestContext } from "@playwright/test";
import { lastUserText, startFakeModel, type Reply } from "../support/fake-model";
import { F1Recording } from "../support/race-engineer/f1-recording";
import { AskPanel, conversations } from "../support/race-engineer/harness";
import { isAudible } from "../support/race-engineer/radio-audio";
import { UdpFeed } from "../support/race-engineer/udp-feed";
import { messageInput, openLapChat, openVoicePage, useModel, type OpenOptions } from "./support/page";
import { startVoiceServer, type VoiceServer } from "./support/server";
import { microphoneFile, PHRASES } from "./support/speech";

let race: F1Recording;
let server: VoiceServer;
let feed: UdpFeed;

test.beforeAll(async () => {
  server = await startVoiceServer("race-engineer", { RACEIQ_LIVE_WORKER: "1" });
  race = new F1Recording("f1-2025-2026-04-22T11-42-43-029Z.bin.gz");
  feed = new UdpFeed(race, server.udpPort);
  await feed.driveTo(race.range(race.find((data) => data.currentLapS > 8)), 5);
});

test.afterAll(async () => {
  feed?.close();
  await server?.stop();
});

/** The radio of a live race, with voice off and a scripted model. */
async function session(request: APIRequestContext, answer: string, options: OpenOptions) {
  let reply: Reply = { text: answer };
  const model = await startFakeModel(() => reply);
  await useModel(request, server.url, model.url, { radioRaceEngineerEnabled: true, raceEngineerTalkKey: "F9" });
  const voice = await openVoicePage(server, options);
  const panel = new AskPanel({ server, reply: (next) => { reply = next(model.calls.at(-1)!); } }, voice.page);
  await panel.open("/live");
  return { model, voice, panel, close: async () => { await voice.close(); await model.close(); } };
}

const wordsOf = (text: string) => text.toLowerCase().match(/[a-z]+/g) ?? [];

/** Recognition may miss a word; most of the phrase has to be there. */
function expectSpoken(heard: string, phrase: string): void {
  const words = wordsOf(heard);
  const expected = wordsOf(phrase);
  expect(expected.filter((word) => words.includes(word)).length, `heard "${heard}"`).toBeGreaterThan(expected.length * 0.6);
}

test("S11 hands-free answers the driver but not the engineer's own words or a stray word", async ({ request }) => {
  const { model, voice, panel, close } = await session(request, Array(3).fill(PHRASES.speed).join(" "), {
    microphone: microphoneFile("engineer-hands-free", [[2, "braking"], [11, "speed"], [24, "stray"]], 30),
  });
  try {
    await expect(panel.panel.getByRole("button", { name: "Hands-free" })).toHaveAttribute("aria-pressed", "true");
    await panel.panel.getByRole("button", { name: "Start voice" }).click();
    await expect(panel.panel.getByRole("status").filter({ hasText: "Listening" })).toBeVisible({ timeout: 60_000 });
    const listeningAt = Date.now();
    await expect.poll(() => model.calls.length, { timeout: 30_000 }).toBe(1);
    expectSpoken(lastUserText(model.calls[0]!), PHRASES.braking);
    await expect(panel.answer).toContainText(PHRASES.speed);
    await voice.page.waitForTimeout(Math.max(0, 29_000 - (Date.now() - listeningAt)));

    const heard = voice.frames.filter(({ type }) => type === "final").map(({ text }) => text ?? "");
    console.log(`S11 heard ${JSON.stringify(heard)}`);
    // The engineer's sentence was recognised, so staying silent was a decision.
    expectSpoken(heard[1] ?? "", PHRASES.speed);
    // The acknowledgement and the answer were played, for more than two seconds together.
    expect(panel.audio.filter(isAudible).length).toBeGreaterThan(100);
    expect(model.calls).toHaveLength(1);
    expect(new Set(conversations(panel.frames).flatMap(({ question }) => question ? [question] : [])).size).toBe(1);
    expect(voice.errors).toEqual([]);
  } finally {
    await close();
  }
});

test("S18 with a wake word he ignores chatter and answers when he is addressed", async ({ request }) => {
  const { model, voice, panel, close } = await session(request, "Your pace is good.", {
    microphone: microphoneFile("engineer-wake-word", [[3, "gear"], [14, "wake"]], 26),
  });
  const mode = (name: string) => panel.panel.getByRole("button", { name, exact: true });
  try {
    await mode("Wake word").click();
    await expect(mode("Wake word")).toHaveAttribute("aria-pressed", "true");
    await panel.panel.getByRole("button", { name: "Start voice" }).click();
    await expect(panel.panel.getByRole("status").filter({ hasText: "Say “Engineer”" })).toBeVisible({ timeout: 60_000 });
    const heard = () => voice.frames.filter(({ type }) => type === "final").map(({ text }) => text ?? "");
    await expect.poll(() => heard().length, { timeout: 30_000 }).toBeGreaterThan(0);
    // The chatter was recognised, so staying silent was a decision.
    expectSpoken(heard()[0]!, PHRASES.gear);
    expect(model.calls).toEqual([]);
    await expect.poll(() => model.calls.length, { timeout: 30_000 }).toBe(1);
    expect(lastUserText(model.calls[0]!).toLowerCase()).toContain("pace");
    expect(lastUserText(model.calls[0]!).toLowerCase()).not.toContain("engineer");
    await expect(panel.answer).toHaveText("Your pace is good.");
    await mode("Hands-free").click();
    await expect(mode("Hands-free")).toHaveAttribute("aria-pressed", "true");
    expect(voice.errors).toEqual([]);
  } finally {
    await close();
  }
});

test("S11 push to talk follows the talk key, a mode switch drops the unfinished question, and the choice and microphone move with the driver", async ({ request }) => {
  const { model, voice, panel, close } = await session(request, "Use third gear there.", { microphone: microphoneFile("engineer-push-to-talk", Array.from({ length: 12 }, (_, index): [number, "gear"] => [3 + index * 10, "gear"]), 125) });
  const { page } = voice;
  const mode = (name: string) => panel.panel.getByRole("button", { name, exact: true });
  const status = (text: string) => panel.panel.getByRole("status").filter({ hasText: text });
  try {
    await mode("Push to talk").click();
    await expect(mode("Push to talk")).toHaveAttribute("aria-pressed", "true");
    await panel.panel.getByRole("button", { name: "Start voice" }).click();
    await expect(status("Voice on. Hold to talk.")).toBeVisible({ timeout: 60_000 });
    await page.keyboard.down("F9");
    await expect(status("Listening")).toBeVisible();
    await page.waitForTimeout(8_000);
    expect(model.calls).toEqual([]);
    await page.keyboard.up("F9");
    await expect.poll(() => model.calls.length, { timeout: 20_000 }).toBe(1);
    expectSpoken(lastUserText(model.calls[0]!), PHRASES.gear);
    await expect(panel.answer).toHaveText("Use third gear there.");

    // The driver keeps repeating the phrase; the switch comes in the middle of one.
    const partials = () => voice.frames.filter(({ type }) => type === "partial").length;
    const before = partials();
    await mode("Hands-free").click();
    await expect.poll(partials, { timeout: 20_000, intervals: [20] }).toBeGreaterThan(before);
    await mode("Push to talk").click();
    await expect(status("Voice on. Hold to talk.")).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(8_000);
    expect(model.calls).toHaveLength(1);

    await page.reload();
    await panel.open("/live");
    await expect(mode("Push to talk")).toHaveAttribute("aria-pressed", "true");

    await panel.panel.getByRole("button", { name: "Start voice" }).click();
    await expect(status("Voice on. Hold to talk.")).toBeVisible({ timeout: 60_000 });
    expect((await voice.audio()).tracks.live).toBe(1);
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "Home" }).click();
    await expect.poll(async () => (await voice.audio()).tracks.live).toBe(0);
    await openLapChat(voice, request, server.url);
    await expect(messageInput(page)).toBeEditable();
    await page.getByRole("button", { name: "Start voice chat" }).click();
    await expect.poll(async () => (await voice.audio()).tracks.live, { timeout: 60_000 }).toBe(1);
    expect(voice.errors).toEqual([]);
  } finally {
    await close();
  }
});
