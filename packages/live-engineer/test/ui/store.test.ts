import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { expect, test } from "bun:test";
import { useLiveEngineerStore } from "../../ui/store";

const voiceBase = { protocolVersion: 3, mode: "automatic", priority: "normal", sourceSequence: 1, text: "Pace line", segmentIds: ["pace.one"], sessionId: "s", timelineEpoch: 1, createdSessionTimeMs: 0, expiresSessionTimeMs: 1000 } as const;
const resetStore = () => { useLiveEngineerStore.setState({ voiceCurrent: null, voiceQueue: [], playback: "idle", outbound: [] }); return useLiveEngineerStore.getState(); };
const flagLine = (deliveryId: string, flag: string) => ({ type: "live-engineer-voice-line", family: "race-engineer", deliveryId, decisionId: deliveryId, ...voiceBase, segmentIds: [`race-engineer.${flag}-flag`] }) as never;

test("a flag line arriving mid-playback plays right after, keeping only the latest flag", () => {
  const store = resetStore();
  store.receiveVoiceLine(flagLine("white", "white"), 500);
  store.receiveVoiceLine(flagLine("yellow", "yellow"), 500);
  store.receiveVoiceLine(flagLine("blue", "blue"), 500);
  expect(store.takeOutbound()).toMatchObject({ deliveryId: "yellow", status: "failed", reason: "superseded" });
  store.finishVoiceLine("white");
  expect(useLiveEngineerStore.getState().voiceCurrent?.deliveryId).toBe("blue");
  store.finishVoiceLine("blue");
  expect(useLiveEngineerStore.getState().voiceCurrent).toBeNull();
});

const hazardLine = (deliveryId: string, segment = "hazard-slow-ahead") => ({ type: "live-engineer-voice-line", family: "race-engineer", deliveryId, decisionId: deliveryId, ...voiceBase, segmentIds: [`race-engineer.${segment}`] }) as never;

test("a slow car or incident cuts off a line that can wait", () => {
  for (const segment of ["hazard-slow-ahead", "hazard-stopped-ahead", "incident-crash"]) {
    const store = resetStore();
    store.receiveVoiceLine(flagLine("white", "white"), 500);
    store.receiveVoiceLine(hazardLine("hazard", segment), 500);
    expect(useLiveEngineerStore.getState().voiceCurrent?.deliveryId).toBe("hazard");
    expect(store.takeOutbound()).toMatchObject({ deliveryId: "white", status: "preempted" });
  }
});

test("a flag never cancels a waiting lap time, and a lap time never cancels a waiting flag", () => {
  for (const [first, second] of [["lap", "yellow"], ["yellow", "lap"]] as const) {
    const store = resetStore();
    const line = (id: "lap" | "yellow") => id === "lap" ? lapLine(id) : flagLine(id, "yellow");
    store.receiveVoiceLine(flagLine("blue", "blue"), 500);
    store.receiveVoiceLine(line(first), 500);
    store.receiveVoiceLine(line(second), 500);
    expect(store.takeOutbound()).toBeUndefined();
    store.finishVoiceLine("blue");
    expect(useLiveEngineerStore.getState().voiceCurrent?.deliveryId).toBe(first);
    store.finishVoiceLine(first);
    expect(useLiveEngineerStore.getState().voiceCurrent?.deliveryId).toBe(second);
  }
});

test("a hazard waits for the spotter or another hazard, ahead of queued lines", () => {
  const store = resetStore();
  store.receiveVoiceLine(hazardLine("first"), 500);
  store.receiveVoiceLine(flagLine("yellow", "yellow"), 500);
  store.receiveVoiceLine(hazardLine("second"), 500);
  store.receiveVoiceLine(hazardLine("third"), 500);
  expect(store.takeOutbound()).toMatchObject({ deliveryId: "second", status: "failed", reason: "superseded" });
  store.finishVoiceLine("first");
  expect(useLiveEngineerStore.getState().voiceCurrent?.deliveryId).toBe("third");
  store.finishVoiceLine("third");
  expect(useLiveEngineerStore.getState().voiceCurrent?.deliveryId).toBe("yellow");
});

test("a lap time arriving while a gap call plays is spoken right after it", () => {
  const store = resetStore();
  store.receiveVoiceLine({ type: "live-engineer-voice-line", family: "race-engineer", deliveryId: "gap", decisionId: "gap", ...voiceBase }, 500);
  store.receiveVoiceLine({ type: "live-engineer-voice-line", family: "race-engineer", deliveryId: "lap", decisionId: "lap", ...voiceBase, segmentIds: ["lap.lead.your-lap-was", "lap.body.1-32", "lap.tenth.4"] }, 500);
  expect(store.takeOutbound()).toBeUndefined();
  store.finishVoiceLine("gap");
  expect(useLiveEngineerStore.getState().voiceCurrent?.deliveryId).toBe("lap");
});

const damageLine = (deliveryId: string) => ({ type: "live-engineer-voice-line", family: "race-engineer", deliveryId, decisionId: deliveryId, ...voiceBase, segmentIds: [`race-engineer.damage-front-wing`] }) as never;
const lapLine = (deliveryId: string) => ({ type: "live-engineer-voice-line", family: "race-engineer", deliveryId, decisionId: deliveryId, ...voiceBase, segmentIds: ["lap.lead.your-lap-was"] }) as never;

test("damage arriving while another line plays is spoken right after it", () => {
  const store = resetStore();
  store.receiveVoiceLine({ type: "live-engineer-voice-line", family: "race-engineer", deliveryId: "gap", decisionId: "gap", ...voiceBase }, 500);
  store.receiveVoiceLine(damageLine("damage"), 500);
  expect(store.takeOutbound()).toBeUndefined();
  store.finishVoiceLine("gap");
  expect(useLiveEngineerStore.getState().voiceCurrent?.deliveryId).toBe("damage");
});

test("queued damage is never superseded by a later lap time or flag", () => {
  const store = resetStore();
  store.receiveVoiceLine({ type: "live-engineer-voice-line", family: "race-engineer", deliveryId: "gap", decisionId: "gap", ...voiceBase }, 500);
  store.receiveVoiceLine(damageLine("damage"), 500);
  store.receiveVoiceLine(lapLine("lap"), 500);
  expect(store.takeOutbound()).toBeUndefined();
  store.finishVoiceLine("gap");
  expect(useLiveEngineerStore.getState().voiceCurrent?.deliveryId).toBe("damage");
  store.finishVoiceLine("damage");
  expect(useLiveEngineerStore.getState().voiceCurrent?.deliveryId).toBe("lap");
});

test("damage supersedes a queued lap time and keeps later damage callouts", () => {
  const store = resetStore();
  store.receiveVoiceLine({ type: "live-engineer-voice-line", family: "race-engineer", deliveryId: "gap", decisionId: "gap", ...voiceBase }, 500);
  store.receiveVoiceLine(lapLine("lap"), 500);
  store.receiveVoiceLine(damageLine("damage-1"), 500);
  store.receiveVoiceLine(damageLine("damage-2"), 500);
  expect(store.takeOutbound()).toMatchObject({ deliveryId: "lap", status: "failed", reason: "superseded" });
  store.finishVoiceLine("gap");
  expect(useLiveEngineerStore.getState().voiceCurrent?.deliveryId).toBe("damage-1");
  store.finishVoiceLine("damage-1");
  expect(useLiveEngineerStore.getState().voiceCurrent?.deliveryId).toBe("damage-2");
});

test("rejects expired voice lines with terminal expired status", () => { const store = resetStore(); store.receiveVoiceLine({ type: "live-engineer-voice-line", deliveryId: "expired", decisionId: "expired-decision", family: "opponent-pace", ...voiceBase, createdSessionTimeMs: 100, expiresSessionTimeMs: 200 } as never, 300); expect(useLiveEngineerStore.getState().voiceCurrent).toBeNull(); expect(store.takeOutbound()).toMatchObject({ deliveryId: "expired", status: "failed", reason: "expired" }); });
test("browser retains no second automatic race-engineer voice line", () => { const store = resetStore(); store.receiveVoiceLine({ type: "live-engineer-voice-line", family: "opponent-pace", deliveryId: "one", decisionId: "one", ...voiceBase }, 500); store.receiveVoiceLine({ type: "live-engineer-voice-line", family: "opponent-pace", deliveryId: "two", decisionId: "two", ...voiceBase }, 500); expect(useLiveEngineerStore.getState().voiceCurrent?.deliveryId).toBe("one"); store.finishVoiceLine("one"); expect(useLiveEngineerStore.getState().voiceCurrent).toBeNull(); expect(store.takeOutbound()).toMatchObject({ deliveryId: "two", reason: "superseded" }); });
test("Spotter preempts race-engineer voice and reports superseded terminal status", () => { const store = resetStore(); store.receiveVoiceLine({ type: "live-engineer-voice-line", family: "opponent-pace", deliveryId: "race", decisionId: "race", ...voiceBase, segmentIds: ["line.one"] }, 500); store.receiveVoiceLine({ type: "live-engineer-voice-line", family: "spotter", deliveryId: "spot", decisionId: "spot", ...voiceBase, segmentIds: ["line.one"] }, 500); expect(useLiveEngineerStore.getState().voiceCurrent?.family).toBe("spotter"); expect(store.takeOutbound()).toMatchObject({ deliveryId: "race", status: "preempted", reason: "superseded" }); });
test("tracks outbound controls", () => { const store = resetStore(); store.enqueueControl({ type: "live-engineer-delivery-status", protocolVersion: 3, deliveryId: "d4", status: "started" }); expect(store.takeOutbound()?.type).toBe("live-engineer-delivery-status"); });

test("session-relative voice survives receipt but not a delayed transport", () => {
  const store = resetStore();
  const line = { ...voiceBase, type: "live-engineer-voice-line", deliveryId: "live", decisionId: "call", family: "spotter", createdSessionTimeMs: 30_000, issuedSessionTimeMs: 31_000, expiresSessionTimeMs: 32_000 } as const;
  store.receiveVoiceLine(line);
  expect(useLiveEngineerStore.getState().voiceCurrent?.deliveryId).toBe("live");
  store.finishVoiceLine("live");
  store.receiveVoiceLine({ ...line, sentAtUnixMs: Date.now() - 2000 });
  expect(store.takeOutbound()).toMatchObject({ status: "failed", reason: "expired" });
});

const spokenLine = (deliveryId: string, family: "spotter" | "race-engineer", segmentId: string, revision = 1) => ({
  type: "live-engineer-voice-line" as const, protocolVersion: 3 as const, deliveryId, decisionId: deliveryId, family, mode: "automatic" as const,
  priority: "low" as const, sourceSequence: 1, sessionId: "experiment-run:12", timelineEpoch: revision, createdSessionTimeMs: 0, expiresSessionTimeMs: 60_000, segmentIds: [segmentId], text: deliveryId,
});

test("a spotter call goes before an experiment line in either arrival order", () => {
  for (const spotterFirst of [true, false]) {
    useLiveEngineerStore.getState().resetVoice();
    const lines = [spokenLine("spotter", "spotter", "spotter.car-left"), spokenLine("target", "race-engineer", "race-engineer.experiment-target-reached")];
    for (const line of spotterFirst ? lines : lines.reverse()) useLiveEngineerStore.getState().receiveVoiceLine(line, 0);
    expect(useLiveEngineerStore.getState().voiceCurrent?.deliveryId).toBe("spotter");
    useLiveEngineerStore.getState().finishVoiceLine("spotter");
    expect(useLiveEngineerStore.getState().voiceCurrent?.deliveryId).toBe("target");
  }
});

test("a waiting experiment line is dropped once its run moves on or ends", () => {
  for (const [revision, state] of [[8, "recording"], [7, "ended"]] as const) {
    useLiveEngineerStore.getState().resetVoice();
    useLiveEngineerStore.getState().receiveVoiceLine(spokenLine("spotter", "spotter", "spotter.car-left"), 0);
    useLiveEngineerStore.getState().receiveVoiceLine(spokenLine("target", "race-engineer", "race-engineer.experiment-target-reached", 7), 0);
    useLiveEngineerStore.getState().noteExperimentRun({ id: 12, revision, state } as ExperimentRunView);
    useLiveEngineerStore.getState().finishVoiceLine("spotter");
    expect(useLiveEngineerStore.getState().voiceCurrent).toBeNull();
  }
});
