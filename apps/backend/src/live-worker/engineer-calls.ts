import { answerEngineerQuery, readEngineerBrief, readEngineerLapInfo } from "@raceiq/backend-core/live-strategy/engineer-queries";
import { liveScreenStandings } from "@raceiq/backend-core/live-strategy/screen-standings/live";
import { liveEngineerSession } from "@raceiq/backend-core/telemetry/live-pipeline";
import type { LiveWorkerCalls } from "./protocol";

export type EngineerCalls = Pick<LiveWorkerCalls, "engineerBrief" | "engineerQuery" | "engineerLapInfo">;

/** Answers from the live session of the thread that runs it. */
export const engineerCalls: EngineerCalls = {
  engineerBrief: async (plan) => {
    await liveScreenStandings.questionRead();
    return readEngineerBrief(liveEngineerSession(), plan);
  },
  engineerQuery: async (tool, args, context) => {
    await liveScreenStandings.questionRead();
    return answerEngineerQuery(liveEngineerSession(), tool, args as never, context);
  },
  engineerLapInfo: async () => readEngineerLapInfo(liveEngineerSession()),
};
