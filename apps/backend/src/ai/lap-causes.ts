import { Effect } from "effect";
import { isPitCycleLap } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { getLapMetaById, getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { isCoachingPaceLap } from "@raceiq/shared/racing/lap-classification";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { LapCauseTrees } from "@raceiq/shared/racing/tuning/causes";
import { runCachedLapJob } from "../worker-pool/result-cache";
import { lapCauses, type LapStint } from "./lap-causes-job";

const MIN_STINT_PACE_LAPS = 5;

/** The laps around one lap without a pit stop between them. Expects the session's laps in driving order. */
function lapStint(laps: readonly LapMeta[], lapId: number): LapStint {
  const at = laps.findIndex(({ id }) => id === lapId);
  if (at < 0 || isPitCycleLap(laps[at]!)) return { lapIds: [], compared: null };
  const before = laps.findLastIndex((lap, index) => index < at && isPitCycleLap(lap));
  const after = laps.findIndex((lap, index) => index > at && isPitCycleLap(lap));
  const stint = laps.slice(before + 1, after < 0 ? laps.length : after);
  const pace = stint.filter((lap) => lap.isValid && isCoachingPaceLap(lap));
  return {
    lapIds: stint.map(({ id }) => id),
    compared: pace.length < MIN_STINT_PACE_LAPS ? null : { earlyId: pace[1]!.id, lateId: pace.at(-1)!.id },
  };
}

/** The cause trees of one lap; null when the lap does not exist. */
export const loadLapCauses = (lapId: number): Effect.Effect<LapCauseTrees | null, unknown> => Effect.tryPromise({
  try: async (signal) => {
    const lap = await getLapMetaById(lapId);
    if (!lap?.gameId) return null;
    const stint = lapStint(await getSessionLaps(lap.gameId, lap.sessionId), lapId);
    const { compared } = stint;
    const { causes } = await runCachedLapJob(lapCauses, { lapId, stint }, {
      lapIds: compared ? [...new Set([lapId, compared.earlyId, compared.lateId])] : [lapId],
      keep: ({ allDecoded }) => allDecoded,
      signal,
    });
    return causes;
  },
  catch: (cause) => cause,
});
