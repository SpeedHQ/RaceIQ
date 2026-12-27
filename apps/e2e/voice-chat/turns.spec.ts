import { expect, test } from "@playwright/test";
import { startFakeModel, type FakeModel, type Reply } from "../support/fake-model";
import { openLapChat, openVoicePage, startVoice, typedChatWorks, useModel, voiceBar } from "./support/page";
import { startVoiceServer, type VoiceServer } from "./support/server";
import { microphoneFile, type Phrase } from "./support/speech";

let server: VoiceServer;

test.beforeAll(async () => {
  server = await startVoiceServer("turns");
});
test.afterAll(() => server?.stop());

const ANSWER: Reply = { text: "Brake a little later into turn one. Carry more speed through the middle of it. Then get on the throttle early. That should find you two tenths.", chunkMs: 180 };
const long = (label: string): Reply => ({ text: Array.from({ length: 30 }, (_, index) => `${label} point number ${index + 1} is about your braking and throttle.`).join(" "), chunkMs: 60 });

async function session(request: Parameters<typeof useModel>[0], replyFor: (turn: number) => Reply, cues: [number, Phrase][], seconds: number) {
  const model: FakeModel = await startFakeModel(replyFor);
  await useModel(request, server.url, model.url);
  const voice = await openVoicePage(server, { microphone: microphoneFile("turns", cues, seconds) });
  await openLapChat(voice, request, server.url);
  await startVoice(voice.page);
  return { model, voice, close: async () => { await voice.close(); await model.close(); } };
}

test("E2E-1 a spoken question becomes one message and is answered aloud", async ({ request }) => {
  const phrases: Phrase[] = ["braking", "exit", "tyres", "gear", "speed", "braking", "exit"];
  const cues = phrases.map((phrase, index): [number, Phrase] => [6 + index * 12, phrase]);
  const { model, voice, close } = await session(request, () => ANSWER, cues, 6 + phrases.length * 12);
  try {
    await expect.poll(() => model.calls.filter((call) => call.finishedAt).length, { timeout: 150_000, intervals: [500] }).toBe(phrases.length);
    await voice.page.waitForTimeout(6000);
    const audio = await voice.audio();
    expect(voice.frames.some((frame) => frame.type === "partial" && frame.text)).toBe(true);
    expect(voice.chatRequests).toHaveLength(phrases.length);
    expect(audio.heard).toHaveLength(phrases.length);
    for (const request of voice.chatRequests) expect(JSON.parse(request.body)).toMatchObject({ voice: true });

    const turns = audio.heard.map((heard, index) => {
      const call = model.calls[index];
      const first = audio.played.find((entry) => entry.speech && entry.start > heard.end);
      expect(first, `turn ${index + 1} audio`).toBeDefined();
      expect(first!.start, `turn ${index + 1} audio before the reply finished`).toBeLessThan(call.finishedAt!);
      const final = voice.frames.filter((frame) => frame.type === "final")[index];
      const modelMs = call.firstSentenceAt! - call.receivedAt;
      return { latency: Math.round(first!.start - heard.end - modelMs), finalMs: Math.round(final.at - heard.end), sendMs: Math.round(call.receivedAt - final.at), ttsMs: Math.round(first!.start - call.firstSentenceAt!), modelMs };
    });
    const sorted = turns.map((turn) => turn.latency).sort((left, right) => left - right);
    const p50 = sorted[Math.floor(sorted.length / 2)];
    console.log(`E2E-1 turns ${JSON.stringify(turns)}`);
    console.log(`E2E-1 end of speech to first audio, excluding model time: p50 ${p50} ms, min ${sorted[0]}, max ${sorted.at(-1)} (target 1000)`);
    expect(voice.errors).toEqual([]);
    expect(p50).toBeLessThanOrEqual(1000);
  } finally {
    await close();
  }
});

test("E2E-2 speaking over the reply and over thinking stops it and sends the new turn", async ({ request }) => {
  const replies: Reply[] = [long("Firstreply"), { ...long("Secondreply"), thinkingMs: 25_000 }, ANSWER];
  const { model, voice, close } = await session(request, (turn) => replies[turn], [[6, "braking"], [20, "stop"], [31, "gear"]], 45);
  try {
    await expect.poll(() => model.calls.length, { timeout: 90_000, intervals: [500] }).toBe(3);
    await expect.poll(() => voice.spoken.some((text) => text.startsWith("Brake a little"))).toBe(true);
    const audio = await voice.audio();
    const onset = audio.heard[1].start;
    expect(audio.played.some((entry) => entry.speech && entry.start < onset), "the first reply was speaking").toBe(true);
    const nextTurn = audio.heard[2].start;
    const stops = audio.played.flatMap((entry) => (entry.speech && entry.stoppedAt !== null && entry.stoppedAt >= onset && entry.stoppedAt < nextTurn ? [entry.stoppedAt] : []));
    expect(stops.length, "audio was stopped").toBeGreaterThan(0);
    const latency = Math.round(Math.max(...stops) - onset);
    console.log(`E2E-2 interruption latency: ${latency} ms (target 300)`);
    const resumed = audio.played.filter((entry) => entry.speech && entry.start > onset + 300 && entry.start < nextTurn && (entry.stoppedAt === null || entry.stoppedAt > entry.start));
    expect(resumed, "the first reply stays silent").toEqual([]);
    expect(voice.chatRequests).toHaveLength(3);
    expect(voice.spoken.filter((text) => text.startsWith("Secondreply"))).toEqual([]);
    await expect(voice.page.getByText(/Secondreply point/)).toHaveCount(0);
    await expect(voiceBar(voice.page)).toBeVisible();
    await expect(voice.page.getByRole("alert")).toHaveCount(0);
    expect(latency).toBeLessThanOrEqual(300);
  } finally {
    await close();
  }
});

test("E2E-4 a radio callout plays first and the interrupted sentence repeats once", async ({ request }) => {
  const sentences = ["Your first sector is the weakest one on this lap.", "You brake much earlier than the reference into the chicane.", "The exit speed there costs you down the whole back straight.", "Fix the chicane first and then look at the final corner."];
  const { voice, close } = await session(request, () => ({ text: sentences.join(" "), chunkMs: 30 }), [[6, "braking"]], 20);
  try {
    await expect.poll(async () => (await voice.audio()).played.some((entry) => entry.speech), { timeout: 60_000 }).toBe(true);
    await voice.page.waitForTimeout(600);
    expect((await request.post(`${server.url}/api/live-engineer/radio-test`, { data: { volume: 0.5 } })).ok()).toBe(true);
    await expect.poll(async () => (await voice.audio()).played.some((entry) => !entry.speech && entry.end - entry.start > 500)).toBe(true);
    await expect(voiceBar(voice.page).getByRole("status")).toHaveText("Listening", { timeout: 60_000 });
    const audio = await voice.audio();
    const radio = audio.played.filter((entry) => !entry.speech);
    const radioStart = Math.min(...radio.map((entry) => entry.start));
    const radioEnd = Math.max(...radio.map((entry) => entry.end));
    const overlapping = audio.played.filter((entry) => entry.speech && entry.start < radioEnd && (entry.stoppedAt ?? entry.end) > radioStart + 100);
    console.log(`E2E-4 radio ${Math.round(radioEnd - radioStart)} ms, chat audio overlapping it: ${overlapping.length}, requests: ${JSON.stringify(voice.spoken)}`);
    expect(overlapping).toEqual([]);
    // A sentence fetched ahead but never audible may be requested again; only what was heard counts.
    const heard = audio.played.filter((entry) => entry.speech && (entry.stoppedAt === null || entry.stoppedAt > entry.start));
    const heardBefore = new Set(heard.filter((entry) => entry.start < radioStart).map((entry) => entry.text));
    const heardAfter = new Set(heard.filter((entry) => entry.start >= radioEnd - 100).map((entry) => entry.text));
    const repeated = [...heardBefore].filter((text) => heardAfter.has(text));
    console.log(`E2E-4 heard again after the callout: ${JSON.stringify(repeated)}`);
    expect(repeated).toHaveLength(1);
    expect(new Set([...heardBefore, ...heardAfter])).toEqual(new Set(sentences));
    for (const sentence of sentences) expect(voice.spoken.filter((text) => text === sentence).length).toBeLessThanOrEqual(2);
    expect(audio.played.some((entry) => entry.speech && entry.start >= radioEnd - 100)).toBe(true);
  } finally {
    await close();
  }
});

test("E2E-10 a finished reply plays again on request without voice mode", async ({ request }) => {
  const model = await startFakeModel(() => ANSWER);
  await useModel(request, server.url, model.url);
  const voice = await openVoicePage(server);
  try {
    await openLapChat(voice, request, server.url);
    await typedChatWorks(voice, "That should find you two tenths.");
    const play = voice.page.getByRole("button", { name: "Play reply" });
    const stop = voice.page.getByRole("button", { name: "Stop playback" });
    await play.click();
    await expect.poll(async () => (await voice.audio()).played.filter((entry) => entry.speech).length).toBeGreaterThan(0);
    await stop.click();
    await expect(play).toBeVisible();
    expect((await voice.audio()).played.some((entry) => entry.stoppedAt !== null)).toBe(true);

    voice.spoken.length = 0;
    await play.click();
    await expect(stop).toBeVisible();
    await expect(play).toBeVisible({ timeout: 60_000 });
    expect(voice.spoken).toEqual(ANSWER.text.match(/[^.]+\./g)!.map((sentence) => sentence.trim()));
    expect((await voice.audio()).tracks).toEqual({ live: 0, ended: 0 });
    expect(voice.chatRequests).toHaveLength(1);
    expect(voice.errors).toEqual([]);
  } finally {
    await voice.close();
    await model.close();
  }
});

test("E2E-11 voice chat starts on click, hands-free first and then in the last mode used", async ({ request }) => {
  const { voice, close } = await session(request, () => ANSWER, [], 2);
  const mode = (name: string) => voiceBar(voice.page).getByRole("button", { name, exact: true });
  try {
    await expect(mode("Hands-free")).toHaveAttribute("aria-pressed", "true");
    for (const [name, saved] of [["Push to talk", "push-to-talk"], ["Hands-free", "auto"]]) {
      await mode(name).click();
      await expect.poll(async () => (await (await request.get(`${server.url}/api/settings`)).json()).aiChatVoiceMode).toBe(saved);
      await voice.page.getByRole("button", { name: "Stop voice chat" }).first().click();
      await startVoice(voice.page);
      await expect(mode(name)).toHaveAttribute("aria-pressed", "true");
      await voice.page.getByRole("button", { name: "Stop voice chat" }).first().click();
      await voice.page.reload();
      await openLapChat(voice, request, server.url);
      await startVoice(voice.page);
      await expect(mode(name)).toHaveAttribute("aria-pressed", "true");
    }
    expect(voice.errors).toEqual([]);
  } finally {
    await close();
  }
});

test("E2E-7 silence sends nothing and only prose is spoken, in bounded requests", async ({ request }) => {
  const longSentence = `This single sentence ${"keeps going on about braking points and throttle traces, ".repeat(12)}until it finally ends.`;
  expect(longSentence.length).toBeGreaterThan(700);
  const text = `Here is the summary.\n\n| Sector | Delta |\n| --- | --- |\n| TABLECELL | 0.2 |\n\n\`\`\`ts\nconst CODEBLOCK = 1;\n\`\`\`\n\n${longSentence} That is all.`;
  const { model, voice, close } = await session(request, () => ({ text, chunkMs: 10 }), [[18, "braking"]], 30);
  try {
    await voice.page.waitForTimeout(14_000);
    expect(voice.chatRequests).toEqual([]);
    expect(voice.frames.filter((frame) => frame.type === "partial" || frame.type === "final")).toEqual([]);
    await expect.poll(() => model.calls.length, { timeout: 60_000 }).toBe(1);
    await expect.poll(() => voice.spoken.some((spoken) => spoken.includes("That is all.")), { timeout: 90_000 }).toBe(true);
    console.log(`E2E-7 requests (${voice.spoken.map((spoken) => spoken.length).join(", ")} characters)`);
    expect(Math.max(...voice.spoken.map((spoken) => spoken.length))).toBeLessThanOrEqual(500);
    for (const spoken of voice.spoken) expect(spoken).not.toMatch(/TABLECELL|CODEBLOCK|\||```/);
  } finally {
    await close();
  }
});
