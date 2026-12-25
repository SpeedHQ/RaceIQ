import { expect, test } from "bun:test";
import { EngineerSpeechSink } from "../../ui/audio/engineer-speech-sink";

function setup({ canPlay = true, enabled = true } = {}) {
  const reports: string[] = [];
  const cancelled: number[] = [];
  const streams: { url: string; signal: AbortSignal; open: PromiseWithResolvers<ReadableStream<Uint8Array>> }[] = [];
  const playbacks: { started: PromiseWithResolvers<void>; received: PromiseWithResolvers<void>; ended: PromiseWithResolvers<void> }[] = [];
  const sink = new EngineerSpeechSink({
    openStream: (url, signal) => {
      const open = Promise.withResolvers<ReadableStream<Uint8Array>>();
      streams.push({ url, signal, open });
      return open.promise;
    },
    createPlayer: () => ({
      canPlay: async () => canPlay,
      setVolume() {},
      dispose() {},
      play: () => {
        const index = playbacks.length;
        const playback = { started: Promise.withResolvers<void>(), received: Promise.withResolvers<void>(), ended: Promise.withResolvers<void>() };
        playbacks.push(playback);
        return {
          started: playback.started.promise,
          received: playback.received.promise,
          ended: playback.ended.promise,
          cancel: () => { cancelled.push(index); playback.received.resolve(); playback.ended.resolve(); },
        };
      },
    }),
    report: ({ speechId, status }) => reports.push(`${speechId}:${status}`),
  });
  sink.setEnabled(enabled);
  const play = (speechId: string) => sink.receive({ type: "race-engineer-speech", action: "play", speechId, url: `/speech/${speechId}` });
  const stop = (speechId: string) => sink.receive({ type: "race-engineer-speech", action: "stop", speechId });
  const open = async (index = 0) => { streams[index]!.open.resolve(new ReadableStream()); await settle(); };
  const finish = async (index = 0) => { playbacks[index]!.started.resolve(); await settle(); playbacks[index]!.received.resolve(); playbacks[index]!.ended.resolve(); await settle(); };
  return { sink, reports, cancelled, streams, playbacks, play, stop, open, finish };
}

async function settle() {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

test("a sentence reports started, then finished", async () => {
  const { reports, streams, playbacks, play, open, finish } = setup();
  play("a");
  await open();
  expect(streams[0]!.url).toBe("/speech/a");
  playbacks[0]!.started.resolve();
  await settle();
  expect(reports).toEqual(["a:started"]);
  await finish();
  expect(reports).toEqual(["a:started", "a:finished"]);
});

test("stop silences the sentence at once and reports nothing more", async () => {
  const { reports, cancelled, streams, playbacks, play, stop, open } = setup();
  play("a");
  await open();
  playbacks[0]!.started.resolve();
  await settle();
  stop("a");
  expect(cancelled).toEqual([0]);
  expect(streams[0]!.signal.aborted).toBe(true);
  await settle();
  expect(reports).toEqual(["a:started"]);
});

test("a stop before the audio arrives keeps it from ever playing", async () => {
  const { reports, playbacks, play, stop, open } = setup();
  play("a");
  stop("a");
  await open();
  expect(playbacks).toHaveLength(0);
  expect(reports).toEqual([]);
});

test("a stop for another sentence is ignored", async () => {
  const { reports, cancelled, play, stop, open, finish } = setup();
  play("a");
  await open();
  stop("old");
  expect(cancelled).toEqual([]);
  await finish();
  expect(reports).toEqual(["a:started", "a:finished"]);
});

test("a sentence cut by a callout plays again under the same ID without a stale status", async () => {
  const { reports, play, stop, open, finish } = setup();
  play("a");
  stop("a");
  play("a");
  await open(0);
  await open(1);
  await finish(0);
  expect(reports).toEqual(["a:started", "a:finished"]);
});

test("a radio that is off reports muted without fetching audio", () => {
  const { reports, streams, play } = setup({ enabled: false });
  play("a");
  expect(streams).toHaveLength(0);
  expect(reports).toEqual(["a:muted"]);
});

test("turning the radio off mid-sentence stops it and reports muted", async () => {
  const { sink, reports, cancelled, play, open } = setup();
  play("a");
  await open();
  sink.setEnabled(false);
  expect(cancelled).toEqual([0]);
  await settle();
  expect(reports).toEqual(["a:muted"]);
});

test("a missing stream, a broken stream, blocked audio and an empty stream all report failed", async () => {
  const missing = setup();
  missing.play("a");
  missing.streams[0]!.open.reject(new Error("404"));
  await settle();
  expect(missing.reports).toEqual(["a:failed"]);

  const broken = setup();
  broken.play("a");
  await broken.open();
  broken.playbacks[0]!.started.resolve();
  broken.playbacks[0]!.received.reject(new Error("connection lost"));
  await settle();
  expect(broken.reports).toEqual(["a:started", "a:failed"]);

  const blocked = setup({ canPlay: false });
  blocked.play("a");
  await blocked.open();
  expect(blocked.playbacks).toHaveLength(0);
  expect(blocked.reports).toEqual(["a:failed"]);

  const empty = setup();
  empty.play("a");
  await empty.open();
  empty.playbacks[0]!.received.resolve();
  empty.playbacks[0]!.ended.resolve();
  await settle();
  expect(empty.reports).toEqual(["a:failed"]);
});

test("a lost connection stops the sentence", async () => {
  const { sink, cancelled, play, open } = setup();
  play("a");
  await open();
  sink.receive(null);
  expect(cancelled).toEqual([0]);
});
