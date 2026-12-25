import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { LiveEngineerReplayAnnotationV1 } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";
import { ReplayAudioTimeline, audioEventDurationMs, audioEventSlices } from "../../../ui/dev/ReplayAudioTimeline";

const event: LiveEngineerReplayAnnotationV1 = {
  id: "voice-line/805/0",
  frameIndex: 805,
  timelineMs: 160_572,
  lapNumber: 2,
  position: null,
  stage: "voice-line",
  family: "opponent-pace",
  action: "opponent-pace",
  candidateId: null,
  decisionId: "pace-2",
  priority: "normal",
  reason: null,
  payload: null,
  evidence: [],
  renderedText: "Your lap was one nineteen three, three tenths off overall",
  segmentIds: ["lap.lead.your-lap-was", "lap.body.1-19"],
};

test("audio event duration is the playback lead plus an estimate from the spoken text", () => {
  expect(audioEventSlices(event).map(({ kind, durationMs }) => [kind, durationMs])).toEqual([
    ["lead", 40],
    ["speech", 10 * 380],
  ]);
  expect(audioEventDurationMs(event)).toBe(40 + 3_800);
  expect(audioEventSlices({ ...event, renderedText: null })[1]?.durationMs).toBe(1_500);
});

test("renders audio blocks with session time and estimated duration", () => {
  const markup = renderToStaticMarkup(
    <ReplayAudioTimeline events={[event]} startTimeMs={0} endTimeMs={405_707} currentTimeMs={160_572} playingId={event.id} onSeek={() => undefined} />,
  );
  expect(markup).toContain('aria-label="Queued audio timeline"');
  expect(markup).toContain("1 lines");
  expect(markup).toContain("left:50%");
  expect(markup.match(/aria-label="Seek to line/g)).toHaveLength(1);
  expect(markup).toContain("2:40.572");
  expect(markup).toContain('aria-current="time"');
});

test("queues simultaneous callouts and trims lines crossing the visible window", () => {
  const line = { ...event, timelineMs: 0, renderedText: "one two three four five six seven eight", audioLineId: "fuel" };
  const markup = renderToStaticMarkup(
    <ReplayAudioTimeline events={[line, { ...line, id: "next" }]} startTimeMs={0} endTimeMs={20_000} currentTimeMs={10_000} playingId={null} onSeek={() => undefined} />,
  );
  expect(markup).toContain("1 lines");
  expect(markup).toContain("left:0%;width:");
});
