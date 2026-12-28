import { act, answerRequests } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { openReplay, replayStage } from "../support/corner-replay";
import { lapMeta, recording } from "../support/workspace-session";

/** What the video recorder drives from outside the page. */
type RecorderWindow = Window & { __recording?: boolean; __totalFrames?: number; __frameTimes?: number[]; __setFrame?: (index: number) => Promise<void> };
const recorder = window as RecorderWindow;

beforeEach(() => {
  answerRequests({});
  recorder.__recording = true;
});
afterEach(() => {
  delete recorder.__recording;
  mock.restore();
  localStorage.clear();
});

test("the recorder waits until the scene has drawn the frame it asked for", async () => {
  const stage = replayStage();
  openReplay({ gameId: "fm-2023", lap: lapMeta(1), replay: recording() });
  const scene = await stage.scene();
  expect(recorder.__totalFrames).toBe(121);
  expect(recorder.__frameTimes?.at(-1)).toBeCloseTo(12, 5);

  let drawn = false;
  const frame = recorder.__setFrame!(75).then(() => { drawn = true; });
  const request = scene.sent.find((message) => message.type === "frame")!;
  expect(request).toMatchObject({ index: 75 });
  scene.reply({ type: "ready", ready: true });
  await act(async () => {});
  expect(drawn).toBe(false);
  scene.reply({ type: "response", id: (request as { id: number }).id });
  await frame;
  expect(drawn).toBe(true);
});

test("a frame still waiting when the replay closes fails, and the page takes no more recorder calls", async () => {
  const stage = replayStage();
  const page = openReplay({ gameId: "fm-2023", lap: lapMeta(1), replay: recording() });
  const scene = await stage.scene();
  const frame = recorder.__setFrame!(75).then(() => "drawn", (error: Error) => error.message);
  page.unmount();
  scene.reply({ type: "disposed" });
  expect(await frame).toBe("Scene runtime disposed");
  expect(recorder.__setFrame).toBeUndefined();
  expect(recorder.__totalFrames).toBeUndefined();
});
