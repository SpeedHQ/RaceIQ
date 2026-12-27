import { expect, test } from "bun:test";
import { RADIO_AUDIO_PACKET_BYTES, RADIO_AUDIO_PACKET_MS, RADIO_AUDIO_SERVER_LEAD_MS } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { damageLine, loudness, peak, radioHarness, silence, speech, spotterLine, voiceLine } from "../../../support/radio/harness";

const INAUDIBLE = 30;

function pendingSpeech() {
  const resolvers: ((wav: ArrayBuffer) => void)[] = [];
  return { resolvers, synthesize: () => new Promise<ArrayBuffer>((resolve) => { resolvers.push(resolve); }) };
}

test("a line reports started with its first packet and completed 40 ms after its last", async () => {
  const { station, time, packets, statuses, statusTimes, speaking, texts } = radioHarness();
  station.receiveLine(voiceLine("line"));
  await time.advance(1000);
  expect(texts).toEqual(["line text"]);
  expect(statuses).toEqual(["line:started", "line:completed"]);
  expect(statusTimes.get("line:started")).toBe(packets[0]!.at);
  expect(statusTimes.get("line:completed")).toBe(packets.at(-1)!.at + 40);
  expect(loudness(packets)).toBeGreaterThan(1000);
  expect(speaking).toEqual([true, false]);
  expect(time.pendingTimers).toBe(0);
});

test("packets are contract sized, never late and never more than the lead ahead", async () => {
  const { station, time, packets } = radioHarness({ synthesize: async () => speech(1000) });
  station.receiveLine(voiceLine("line"));
  await time.advance(3000);
  const start = packets[0]!.at;
  expect(packets.length).toBeGreaterThanOrEqual(50);
  for (const [index, packet] of packets.entries()) {
    expect(packet.bytes).toBe(RADIO_AUDIO_PACKET_BYTES);
    expect((index + 1) * RADIO_AUDIO_PACKET_MS - (packet.at - start)).toBeLessThanOrEqual(RADIO_AUDIO_SERVER_LEAD_MS);
    expect(packet.at - start).toBeLessThanOrEqual(index * RADIO_AUDIO_PACKET_MS);
  }
});

test("a late wake-up catches up, but waking from sleep does not burst", async () => {
  const { station, time, packets } = radioHarness({ synthesize: async () => speech(2000) });
  station.receiveLine(voiceLine("line"));
  await time.advance(100);
  const start = packets[0]!.at;
  time.stall(100);
  await time.advance(0);
  expect(packets.length * RADIO_AUDIO_PACKET_MS - (time.now - start)).toBe(RADIO_AUDIO_SERVER_LEAD_MS);

  const beforeSleep = packets.length;
  time.stall(60_000);
  await time.advance(0);
  expect(packets.length - beforeSleep).toBeLessThanOrEqual(2);
  await time.advance(200);
  expect(packets.length - beforeSleep).toBeLessThanOrEqual(12);
});

test("a preempting line silences the old one within the next packet, even before it is synthesized", async () => {
  const pending = pendingSpeech();
  const { station, time, packets, statuses } = radioHarness({ synthesize: pending.synthesize });
  station.receiveLine(voiceLine("pace", { family: "opponent-pace" }));
  await time.advance(0);
  pending.resolvers[0]!(speech(1000));
  await time.advance(200);
  expect(loudness(packets.slice(-1))).toBeGreaterThan(1000);

  const before = packets.length;
  station.receiveLine(spotterLine("spot"));
  await time.advance(100);
  const after = packets.slice(before);
  expect(after).toHaveLength(1);
  expect(peak(after[0]!.left.subarray(240))).toBe(0);

  pending.resolvers[1]!(speech(200));
  await time.advance(1000);
  expect(statuses).toEqual(["pace:started", "pace:preempted:superseded", "spot:started", "spot:completed"]);
});

test("an idle beep is sent at once, panned at equal power", () => {
  for (const [pan, left, right] of [[-1, 0.5, 0], [0, 0.5 * Math.SQRT1_2, 0.5 * Math.SQRT1_2], [1, 0, 0.5]] as const) {
    const { station, packets, speaking } = radioHarness();
    station.playBeep(pan, 0.5);
    expect(packets).toHaveLength(2);
    expect(Math.abs(peak(packets[0]!.left) - left * 32767)).toBeLessThan(2);
    expect(Math.abs(peak(packets[0]!.right) - right * 32767)).toBeLessThan(2);
    expect(speaking).toEqual([]);
  }
});

test("a beep lasts 60 ms", async () => {
  const { station, time, packets } = radioHarness();
  station.playBeep(0, 1);
  await time.advance(500);
  expect(packets).toHaveLength(3);
  expect(time.pendingTimers).toBe(0);
});

test("overlapping beeps saturate without wrapping", () => {
  const single = radioHarness();
  single.station.playBeep(0, 0.5);
  const { station, time, packets } = radioHarness();
  for (let count = 0; count < 5; count += 1) station.playBeep(0, 1);
  time.stall(20);
  station.playBeep(0, 1);
  const reference = single.packets[1]!.left;
  const mixed = packets[2]!.left;
  expect(peak(mixed)).toBe(32767);
  expect(mixed.subarray(100).some((sample, index) => Math.abs(reference[index + 100]!) > 200 && Math.sign(sample) !== Math.sign(reference[index + 100]!))).toBe(false);
});

test("a beep mixes over speech in the next packet and leaves the line alone", async () => {
  const { station, time, packets, statuses, speaking } = radioHarness({ synthesize: async () => speech(500) });
  station.receiveLine(voiceLine("line"));
  await time.advance(200);
  const before = packets.length;
  station.playBeep(1, 0.3);
  await time.advance(1000);
  const panned = packets.map((packet) => packet.left.some((sample, index) => Math.abs(sample - packet.right[index]!) > 100));
  expect(panned.flatMap((differs, index) => differs ? [index] : [])).toEqual([before, before + 1, before + 2]);
  expect(statuses).toEqual(["line:started", "line:completed"]);
  expect(speaking).toEqual([true, false]);
});

test("a line with no ready client fails and is not kept for later", async () => {
  const { station, time, packets, statuses, client } = radioHarness();
  client.ready = false;
  station.receiveLine(voiceLine("line"));
  station.playBeep(0, 1);
  await time.advance(100);
  client.ready = true;
  station.clientsChanged();
  await time.advance(1000);
  expect(statuses).toEqual(["line:failed:audio-blocked"]);
  expect(packets).toEqual([]);
});

test("a line continues while another client is ready and fails with the queue once none is", async () => {
  const { station, time, packets, statuses, client, speaking } = radioHarness({ synthesize: async () => speech(1000) });
  station.receiveLine(voiceLine("line"));
  station.receiveLine(damageLine("damage"));
  await time.advance(200);
  station.clientsChanged();
  await time.advance(100);
  expect(statuses).toEqual(["line:started"]);
  client.ready = false;
  station.clientsChanged();
  const sent = packets.length;
  await time.advance(1000);
  expect(statuses).toEqual(["line:started", "line:failed:audio-blocked", "damage:failed:audio-blocked"]);
  expect(packets).toHaveLength(sent);
  expect(speaking).toEqual([true, false]);
});

test("reset stops output, clears the queue and reports nothing more", async () => {
  const { station, time, packets, statuses, speaking } = radioHarness({ synthesize: async () => speech(1000) });
  station.receiveLine(voiceLine("line"));
  station.receiveLine(damageLine("damage"));
  await time.advance(200);
  const before = packets.length;
  station.reset();
  await time.advance(1000);
  expect(packets.length - before).toBeLessThanOrEqual(1);
  expect(statuses).toEqual(["line:started"]);
  expect(speaking).toEqual([true, false]);
  expect(time.pendingTimers).toBe(0);
});

test("reset aborts synthesis and ignores its late result", async () => {
  const pending = pendingSpeech();
  const { station, time, packets, statuses, signals } = radioHarness({ synthesize: pending.synthesize });
  station.receiveLine(voiceLine("line"));
  station.reset();
  expect(signals[0]!.aborted).toBe(true);
  pending.resolvers[0]!(speech(100));
  await time.advance(500);
  expect(packets).toEqual([]);
  expect(statuses).toEqual([]);
});

test("switching off the line's own family stops it; other switches do not", async () => {
  const { station, time, packets, statuses, settings } = radioHarness({ synthesize: async () => speech(1000) });
  station.receiveLine(voiceLine("line"));
  await time.advance(200);
  station.applySettings({ ...settings, radioSpotterEnabled: false, radioGameCallouts: { acc: { raceEngineer: false } } });
  await time.advance(200);
  expect(statuses).toEqual(["line:started"]);
  expect(loudness(packets.slice(-1))).toBeGreaterThan(1000);

  const before = packets.length;
  station.applySettings({ ...settings, radioGameCallouts: { "f1-2025": { raceEngineer: false } } });
  await time.advance(500);
  expect(statuses).toEqual(["line:started", "line:muted:radio-disabled"]);
  expect(packets.length - before).toBeLessThanOrEqual(1);
});

test("a disabled family is muted without synthesis, and a line without a game needs any game enabled", async () => {
  const off = radioHarness({ settings: { radioRaceEngineerEnabled: false } });
  off.station.receiveLine(voiceLine("line"));
  off.station.receiveLine(voiceLine("no-game", { gameId: undefined }));
  await off.time.advance(100);
  expect(off.statuses).toEqual(["line:muted:radio-disabled", "no-game:muted:radio-disabled"]);
  expect(off.texts).toEqual([]);

  const other = radioHarness({ settings: { radioRaceEngineerEnabled: false, radioGameCallouts: { acc: { raceEngineer: true } } } });
  other.station.receiveLine(voiceLine("no-game", { gameId: undefined }));
  await other.time.advance(1000);
  expect(other.statuses).toEqual(["no-game:started", "no-game:completed"]);
});

test("a line that expires during synthesis is never sent", async () => {
  const pending = pendingSpeech();
  const { station, time, packets, statuses } = radioHarness({ synthesize: pending.synthesize });
  station.receiveLine(voiceLine("line", { issuedSessionTimeMs: 500, expiresSessionTimeMs: 1000 }));
  await time.advance(600);
  pending.resolvers[0]!(speech(100));
  await time.advance(500);
  expect(statuses).toEqual(["line:failed:expired"]);
  expect(packets).toEqual([]);
});

test("failed synthesis and undecodable speech report their own reasons and free the channel", async () => {
  const { station, time, statuses } = radioHarness({
    synthesize: async (text) => {
      if (text === "down text") throw new Error("503");
      return text === "damage text" ? speech(100) : new ArrayBuffer(4);
    },
  });
  station.receiveLine(voiceLine("down"));
  await time.advance(10);
  station.receiveLine(voiceLine("broken"));
  station.receiveLine(damageLine("damage"));
  await time.advance(1000);
  expect(statuses).toEqual(["down:failed:tts-unavailable", "broken:failed:decode-failed", "damage:started", "damage:completed"]);
});

test("a queued line follows without static between the two", async () => {
  const { station, time, packets, statuses, speaking } = radioHarness({ settings: { radioStaticEnabled: true }, synthesize: async () => silence(200) });
  station.receiveLine(voiceLine("first"));
  await time.advance(50);
  station.receiveLine(damageLine("damage"));
  await time.advance(2000);
  expect(statuses).toEqual(["first:started", "first:completed", "damage:started", "damage:completed"]);
  expect(speaking).toEqual([true, false]);
  const audible = packets.map((packet) => loudness([packet]) > INAUDIBLE);
  const opening = audible.indexOf(false);
  const closing = audible.indexOf(true, opening);
  expect(opening).toBeGreaterThanOrEqual(4);
  expect((closing - opening) * RADIO_AUDIO_PACKET_MS).toBeGreaterThanOrEqual(350);
  expect(audible.slice(closing + 4).some(Boolean)).toBe(false);
});

test("spotter lines have no static", async () => {
  const { station, time, packets } = radioHarness({ settings: { radioStaticEnabled: true }, synthesize: async () => silence(200) });
  station.receiveLine(spotterLine("spot"));
  await time.advance(1000);
  expect(packets.length).toBeGreaterThan(0);
  expect(loudness(packets)).toBe(0);
});

test("a volume change applies from the next packet", async () => {
  const { station, time, packets, settings } = radioHarness({ synthesize: async () => speech(1000) });
  station.receiveLine(voiceLine("line"));
  await time.advance(200);
  const before = packets.length;
  station.applySettings({ ...settings, radioVolume: 0 });
  await time.advance(200);
  expect(loudness(packets.slice(before - 1, before))).toBeGreaterThan(1000);
  expect(loudness(packets.slice(before + 2))).toBeLessThan(INAUDIBLE);
});

test("an announcement plays at its own volume without statuses", async () => {
  const levels: number[] = [];
  for (const volume of [0.02, 1]) {
    const { station, time, packets, statuses, speaking } = radioHarness();
    station.playAnnouncement("Radio check.", volume);
    await time.advance(1000);
    expect(statuses).toEqual([]);
    expect(speaking).toEqual([true, false]);
    levels.push(loudness(packets));
  }
  expect(levels[1]).toBeGreaterThan(levels[0]! * 2);
});

test("a live line takes over from an announcement, which never interrupts a line", async () => {
  const { station, time, texts, statuses, signals, speaking } = radioHarness();
  station.playAnnouncement("first", 0.4);
  station.playAnnouncement("second", 0.4);
  expect(signals[0]!.aborted).toBe(true);
  await time.advance(60);
  station.receiveLine(voiceLine("line"));
  station.playAnnouncement("ignored", 0.4);
  await time.advance(1000);
  expect(texts).toEqual(["first", "second", "line text"]);
  expect(statuses).toEqual(["line:started", "line:completed"]);
  expect(speaking).toEqual([true, false]);
});
