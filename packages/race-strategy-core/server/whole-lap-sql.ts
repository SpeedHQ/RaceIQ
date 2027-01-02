import { TRACK_LIMITS_REASON } from "@raceiq/shared/racing/lap-classification";

/** `isWholeLap` for a query that reads the `laps` table. */
export const WHOLE_LAP_SQL = `(laps.is_valid = 1 OR laps.invalid_reason = '${TRACK_LIMITS_REASON}')`;
