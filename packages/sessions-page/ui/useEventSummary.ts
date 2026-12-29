import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import type { SessionNames } from "../contracts";
import type { SessionEvent, SessionRun } from "./events";
import { formatDay, formatList, formatPosition, formatTime } from "./format";
import { sessionCarName, sessionTrackName } from "./helpers";
import { resultPosition, useRetirementLabel } from "./SessionResultMeta";
import { useStageLabel } from "./SessionType";
import { useCountLabels } from "./useCountLabels";

export function useEventHeading(event: SessionEvent, names: SessionNames, dayStyle: "long" | "short") {
  const first = event.sessions[0]!;
  const startedAt = parseUtcTimestamp(first.createdAt);
  return {
    trackName: sessionTrackName(first, names) || "–",
    carName: sessionCarName(first, names),
    when: `${formatDay(startedAt, getLocale(), dayStyle)}, ${formatTime(startedAt, getLocale())}`,
  };
}

/** One line on how the event went. Only a confirmed result is called a finish; otherwise it is where the recording last saw the car. */
export function useEventSummary(event: SessionEvent): string {
  const lapsSummary = useLapsSummary();
  const raceSummary = useRaceSummary();
  if (event.sessions.every((session) => session.processing.state === "queued" || session.processing.state === "processing")) return m.sessions_event_processing();
  const race = event.stages.find((stage) => stage.kind === "race")?.bestRun;
  return race ? raceSummary(race) : lapsSummary(event);
}

function useLapsSummary(): (event: SessionEvent) => string {
  const stageLabel = useStageLabel();
  const counts = useCountLabels();
  return (event) => {
    const locale = getLocale();
    const lapCount = event.sessions.reduce((total, session) => total + (session.lapCount ?? 0), 0);
    const labels = event.stages.map((stage) => stageLabel(stage.kind, stage.runs[0]!.sessions[0]!.sessionType));
    return m.sessions_event_laps_of({ laps: counts.laps(lapCount), stages: formatList(locale === "en" ? labels.map((label) => label.toLowerCase()) : labels, locale) });
  };
}

function useRaceSummary(): (race: SessionRun) => string {
  const retirementLabel = useRetirementLabel();
  return (race) => {
    const locale = getLocale();
    const result = race.sessions.findLast((session) => resultPosition(session) !== null);
    if (result?.finishingPosition == null) return m.sessions_event_no_position();
    const position = formatPosition(result.finishingPosition, locale);
    const retirement = retirementLabel(result);
    if (retirement) return `${retirement}, P${result.finishingPosition}`;
    if (result.resultOutcomeStatus !== "confirmed" || result.resultClassification !== "finished") return m.sessions_event_last_seen({ position });
    return finishSummary(result.finishingPosition, position, result.qualifyingPosition == null ? null : formatPosition(result.qualifyingPosition, locale));
  };
}

function finishSummary(place: number, position: string, qualified: string | null): string {
  if (place === 1) {
    if (qualified === null) return m.sessions_event_won();
    return qualified === position ? m.sessions_event_won_held({ qualified }) : m.sessions_event_won_from({ qualified });
  }
  if (qualified === null) return m.sessions_event_finished({ position });
  return qualified === position ? m.sessions_event_finished_held({ position, qualified }) : m.sessions_event_finished_from({ position, qualified });
}
