import { reviewLineSpreadJob, type ReviewLineSpreadRunner } from "@raceiq/session-analyse/server/line-spread";
import { runCachedLapJob } from "../result-cache";

export const runReviewLineSpread: ReviewLineSpreadRunner = (input, signal) => runCachedLapJob(reviewLineSpreadJob, input, {
  lapIds: input.lapIds,
  keep: ({ laps }) => laps.length === input.lapIds.length,
  signal,
});
