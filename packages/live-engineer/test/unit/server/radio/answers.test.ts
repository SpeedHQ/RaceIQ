import { expect, test } from "bun:test";
import { loudness, radioHarness, silence, speech, voiceLine } from "../../../support/radio/harness";

test("an answer plays to its end without counting as a callout", async () => {
  const { station, time, packets, callouts, answers, speaking } = radioHarness();
  station.playAnswer("one", speech(200));
  await time.advance(1_000);
  expect(loudness(packets)).toBeGreaterThan(0);
  expect(answers).toEqual(["one:finished"]);
  expect(callouts).toEqual([]);
  expect(speaking).toEqual([true, false]);
  expect(time.pendingTimers).toBe(0);
});

test("a callout cuts the answer at once, and an answer sent during it is ignored", async () => {
  const { station, time, statuses, callouts, answers } = radioHarness();
  station.playAnswer("one", speech(2_000));
  await time.advance(100);
  station.receiveLine(voiceLine("box"));
  expect(callouts).toEqual(["box text"]);
  station.playAnswer("two", speech(200));
  await time.advance(1_000);
  expect(statuses).toEqual(["box:started", "box:completed"]);
  expect(callouts).toEqual(["box text", null]);
  expect(answers).toEqual([]);

  station.playAnswer("one-again", speech(200));
  await time.advance(1_000);
  expect(answers).toEqual(["one-again:finished"]);
});

test("the channel stays taken until the last of several callouts and announcements is over", async () => {
  const { station, time, callouts } = radioHarness();
  station.receiveLine(voiceLine("first"));
  station.receiveLine(voiceLine("flag", { segmentIds: ["race-engineer.damage-front-wing"] }));
  await time.advance(2_000);
  expect(callouts).toEqual(["first text", "flag text", null]);
  station.playAnswer("one", speech(2_000));
  station.playAnnouncement("Radio check.", 0.5);
  await time.advance(2_000);
  expect(callouts.slice(3)).toEqual(["Radio check.", null]);
});

test("a stopped answer falls silent and reports nothing", async () => {
  const { station, time, packets, answers, speaking } = radioHarness();
  station.playAnswer("one", speech(2_000));
  await time.advance(100);
  station.stopAnswer("another");
  expect(speaking).toEqual([true]);
  station.stopAnswer("one");
  await time.advance(200);
  const sent = packets.length;
  await time.advance(2_000);
  expect(packets).toHaveLength(sent);
  expect(answers).toEqual([]);
  expect(speaking).toEqual([true, false]);
});

test("an answer says why it could not play", async () => {
  const { station, time, answers, client, settings } = radioHarness();
  station.playAnswer("broken", new ArrayBuffer(4));
  await time.advance(10);
  station.playAnswer("reset", silence(500));
  await time.advance(10);
  station.reset();
  station.playAnswer("turned-off", speech(2_000));
  await time.advance(10);
  station.applySettings({ ...settings, radioQuestionAudioEnabled: false });
  station.playAnswer("off", speech(200));
  station.applySettings(settings);
  station.playAnswer("closed", speech(2_000));
  await time.advance(10);
  client.ready = false;
  station.clientsChanged();
  station.playAnswer("nobody", speech(200));
  expect(answers).toEqual(["broken:failed", "reset:failed", "turned-off:muted", "off:muted", "closed:failed", "nobody:failed"]);
});

test("spoken question answers are independent of per-game automatic callouts", async () => {
  const { station, time, settings, answers, packets, statuses } = radioHarness({
    settings: { radioSpotterEnabled: false, radioRaceEngineerEnabled: false, radioGameCallouts: {} },
  });
  station.playAnswer("manual", speech(200));
  await time.advance(1_000);
  expect(loudness(packets)).toBeGreaterThan(0);
  expect(answers).toEqual(["manual:finished"]);
  station.receiveLine(voiceLine("automatic"));
  await time.advance(1_000);
  expect(statuses).toContain("automatic:muted:radio-disabled");
  station.applySettings({ ...settings, radioVolume: 0 });
  station.playAnswer("volume-zero", speech(200));
  expect(answers.at(-1)).toBe("volume-zero:muted");
});
