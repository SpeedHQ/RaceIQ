import { expect, test } from "bun:test";
import type { LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { RadioLineQueue } from "../../../../server/radio/line-queue";
import { damageLine, spotterLine, voiceLine } from "../../../support/radio/harness";

const paceLine = (id: string) => voiceLine(id, { family: "opponent-pace" });
const flagLine = (id: string) => voiceLine(id, { segmentIds: [`race-engineer.${id}-flag`] });
const hazardLine = (id: string, segment = "hazard-slow-ahead") => voiceLine(id, { segmentIds: [`race-engineer.${segment}`] });
const lapLine = (id: string) => voiceLine(id, { segmentIds: ["lap.lead.your-lap-was", "lap.body.1-32"] });
const experimentLine = (id: string, revision = 1) => voiceLine(id, { sessionId: "experiment-run:12", timelineEpoch: revision, segmentIds: ["race-engineer.experiment-target-reached"] });

function setup() {
  const clock = { now: 1000, wall: 50_000 };
  const reported: string[] = [];
  const queue = new RadioLineQueue({
    now: () => clock.now, wallNow: () => clock.wall,
    report: (status) => reported.push(`${status.deliveryId}:${status.status}:${status.reason}`),
  });
  const receive = (...lines: LiveEngineerVoiceLineMessageV3[]) => { for (const line of lines) queue.receive({ ...line, issuedSessionTimeMs: 500 }); };
  const playOrder = () => {
    const order: string[] = [];
    while (queue.current) { order.push(queue.current.deliveryId); queue.finish(queue.current.deliveryId); }
    return order;
  };
  return { clock, reported, queue, receive, playOrder };
}

test("a flag line arriving mid-playback plays right after, keeping only the latest flag", () => {
  const { receive, reported, playOrder } = setup();
  receive(flagLine("white"), flagLine("yellow"), flagLine("blue"));
  expect(reported).toEqual(["yellow:failed:superseded"]);
  expect(playOrder()).toEqual(["white", "blue"]);
});

test("a slow car or incident cuts off a line that can wait", () => {
  for (const segment of ["hazard-slow-ahead", "hazard-stopped-ahead", "incident-crash"]) {
    const { receive, reported, queue } = setup();
    receive(flagLine("white"), hazardLine("hazard", segment));
    expect(queue.current?.deliveryId).toBe("hazard");
    expect(reported).toEqual(["white:preempted:superseded"]);
  }
});

test("a flag never cancels a waiting lap time, and a lap time never cancels a waiting flag", () => {
  for (const lines of [[lapLine("lap"), flagLine("yellow")], [flagLine("yellow"), lapLine("lap")]]) {
    const { receive, reported, playOrder } = setup();
    receive(flagLine("blue"), ...lines);
    expect(reported).toEqual([]);
    expect(playOrder()).toEqual(["blue", ...lines.map((line) => line.deliveryId)]);
  }
});

test("a hazard waits for the spotter or another hazard, ahead of queued lines", () => {
  const { receive, reported, playOrder } = setup();
  receive(hazardLine("first"), flagLine("yellow"), hazardLine("second"), hazardLine("third"));
  expect(reported).toEqual(["second:failed:superseded"]);
  expect(playOrder()).toEqual(["first", "third", "yellow"]);

  const spotter = setup();
  spotter.receive(spotterLine("spotter"), hazardLine("hazard"));
  expect(spotter.playOrder()).toEqual(["spotter", "hazard"]);
});

test("queued damage outlives later lap times and flags", () => {
  const { receive, reported, playOrder } = setup();
  receive(paceLine("gap"), damageLine("damage"), lapLine("lap"));
  expect(reported).toEqual([]);
  expect(playOrder()).toEqual(["gap", "damage", "lap"]);
});

test("damage supersedes a queued lap time and keeps later damage callouts", () => {
  const { receive, reported, playOrder } = setup();
  receive(paceLine("gap"), lapLine("lap"), damageLine("damage-1"), damageLine("damage-2"));
  expect(reported).toEqual(["lap:failed:superseded"]);
  expect(playOrder()).toEqual(["gap", "damage-1", "damage-2"]);
});

test("a pace line that finds the channel busy is dropped", () => {
  const { receive, reported, playOrder } = setup();
  receive(paceLine("one"), paceLine("two"));
  expect(reported).toEqual(["two:failed:superseded"]);
  expect(playOrder()).toEqual(["one"]);
});

test("the spotter preempts the race engineer and leaves waiting lines queued", () => {
  const { receive, reported, playOrder } = setup();
  receive(paceLine("race"), damageLine("damage"), spotterLine("spot"));
  expect(reported).toEqual(["race:preempted:superseded"]);
  expect(playOrder()).toEqual(["spot", "damage"]);
});

test("a delivery already current or waiting is ignored", () => {
  const { receive, reported, playOrder } = setup();
  receive(spotterLine("spot"), damageLine("damage"), spotterLine("spot"), damageLine("damage"));
  expect(reported).toEqual([]);
  expect(playOrder()).toEqual(["spot", "damage"]);
});

test("an expired line is refused on receipt and dropped while waiting", () => {
  const { clock, queue, reported } = setup();
  queue.receive(voiceLine("late", { issuedSessionTimeMs: 300, expiresSessionTimeMs: 200 }));
  expect(queue.current).toBeNull();
  queue.receive({ ...paceLine("gap"), issuedSessionTimeMs: 500 });
  queue.receive({ ...damageLine("damage"), issuedSessionTimeMs: 500, expiresSessionTimeMs: 1500 });
  clock.now += 1000;
  queue.finish("gap");
  expect(queue.current).toBeNull();
  expect(reported).toEqual(["late:failed:expired", "damage:failed:expired"]);
});

test("session-relative voice survives receipt but not a delayed transport", () => {
  const { clock, queue, reported } = setup();
  const line = { ...spotterLine("live"), createdSessionTimeMs: 30_000, issuedSessionTimeMs: 31_000, expiresSessionTimeMs: 32_000 };
  queue.receive(line);
  expect(queue.current?.deliveryId).toBe("live");
  queue.finish("live");
  queue.receive({ ...line, sentAtUnixMs: clock.wall - 2000 });
  expect(queue.current).toBeNull();
  expect(reported).toEqual(["live:failed:expired"]);
});

test("the spotter goes before an experiment line in either arrival order", () => {
  for (const lines of [[spotterLine("spotter"), experimentLine("target")], [experimentLine("target"), spotterLine("spotter")]]) {
    const { receive, reported, playOrder } = setup();
    receive(...lines);
    expect(reported).toEqual([]);
    expect(playOrder()).toEqual(["spotter", "target"]);
  }
});

test("every other engineer line goes before a waiting experiment line without cancelling it", () => {
  const { receive, reported, playOrder } = setup();
  receive(experimentLine("current"), paceLine("gap"));
  expect(playOrder()).toEqual(["current", "gap"]);
  receive(paceLine("gap"), experimentLine("target"), flagLine("yellow"), damageLine("damage"));
  expect(reported).toEqual(["yellow:failed:superseded"]);
  expect(playOrder()).toEqual(["gap", "damage", "target"]);
});

test("a waiting experiment line is dropped once its run moves on or ends", () => {
  for (const [revision, ended, kept] of [[7, false, true], [8, false, false], [7, true, false]] as const) {
    const { receive, queue, playOrder } = setup();
    receive(spotterLine("spotter"), experimentLine("target", 7));
    queue.dropOutdatedExperimentLines({ id: 12, revision, ended });
    expect(playOrder()).toEqual(kept ? ["spotter", "target"] : ["spotter"]);
  }
});
