import { getLocale } from "@raceiq/client-platform/runtime";
import { m } from "@raceiq/client-platform/messages";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";

export function buildAnalyseLapOption(lap: LapMeta, locale?: "en" | "de") {
  return {
    value: String(lap.id),
    label: m.analyse_lap_option({ lap: lap.lapNumber, time: formatLapTime(lap.lapTime), ownership: lap.ownership === "others" ? m.import_ownership_others({}, { locale }) : m.import_ownership_mine({}, { locale }), invalid: !lap.isValid ? " ✕" : "" }),
  };
}

/** Names a session by the time of its last listed lap. */
export function lapSessionLabel(sessionLaps: LapMeta[]) {
  const date = parseUtcTimestamp(sessionLaps[sessionLaps.length - 1]!.createdAt);
  return m.analyse_session_group({
    date: date.toLocaleDateString(getLocale()),
    time: date.toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" }),
    count: sessionLaps.length,
  });
}
