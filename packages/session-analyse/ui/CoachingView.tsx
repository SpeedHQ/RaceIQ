import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { RacingLineMapOverlay } from "@raceiq/shared/racing/tracks/racing-line-overlay";
import { useEffect, useMemo, useState } from "react";
import { RACING_LINE_GAMES } from "../contracts/racing-line";
import { RacingLineTrendPanel, racingLineCornerLabel } from "./RacingLineTrendPanel";
import type { LapReview } from "./useLapReview";
import { CoachingTraceChart } from "./review/track-focus/CoachingTraceChart";
import { CoachingTrackMap } from "./review/track-focus/CoachingTrackMap";
import { useLapRacingLines, usePersonalRacingLine } from "@raceiq/client-platform/hooks/racing-line";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";

export const supportsCoaching = (gameId: GameId) => (RACING_LINE_GAMES as readonly string[]).includes(gameId);

export function CoachingView({ review, focusLap }: { review: LapReview; focusLap: LapMeta }) {
  const { gameId, aligned, displayedLaps, primaryLapId } = review;
  const units = useUnits(gameId);
  const [selectedCorner, setSelectedCorner] = useState<number | null>(null);
  const [coachingCursorFrac, setCoachingCursorFrac] = useState<number | null>(null);
  useEffect(() => {
    setSelectedCorner(null);
    setCoachingCursorFrac(null);
  }, [primaryLapId, focusLap.trackId, focusLap.carId]);
  const primaryLap = displayedLaps.find((lap) => lap.id === primaryLapId);
  const personalLine = usePersonalRacingLine(gameId, focusLap.trackId, focusLap.carId);
  const personalReady = personalLine.data?.status === "ready" ? personalLine.data : null;
  const overlayLapQueries = useLapRacingLines(gameId, useMemo(() => [primaryLapId], [primaryLapId]), personalReady?.basis.lapSetHash);
  const primaryComparison = overlayLapQueries[0]?.data;
  const primaryCorners = primaryComparison?.status === "ready" ? primaryComparison.corners : null;
  const racingLineOverlay = useMemo<RacingLineMapOverlay | null>(() => {
    if (!personalReady) return null;
    return {
      line: personalReady.line,
      targets: personalReady.corners,
      primaryLap: primaryCorners,
      selectedCorner,
      onSelectCorner: setSelectedCorner,
      cornerLabel: (target) => racingLineCornerLabel(target),
      formatSpeed: (metresPerSecond) => `${Math.round(units.speed(metresPerSecond))} ${units.speedLabel}`,
      labels: {
        suggestedLine: m.racing_line_map_suggested_line(),
        yourLap: m.racing_line_map_your_lap(),
        brake: m.racing_line_map_brake(),
        apex: m.racing_line_map_apex(),
        fullThrottle: m.racing_line_map_full_throttle(),
        map2d: m.view_2d(),
        map3d: m.view_3d(),
      },
    };
  }, [personalReady, primaryCorners, selectedCorner, units, m]);
  const coachingTracePrimary = useMemo(
    () => {
      const trace = aligned.data?.laps.find((candidate) => candidate.lapId === primaryLapId);
      return trace
        ? { lapNumber: trace.lapNumber, lapTime: trace.lapTime, frac: trace.frac, speedMps: trace.speedMps, brake: trace.brake }
        : null;
    },
    [aligned.data, primaryLapId],
  );

  return (
    <div data-testid="coaching-view" className="grid min-w-0 grid-cols-1 gap-4 px-4 pb-4 @5xl/workspace:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <div className="min-w-0 @5xl/workspace:sticky @5xl/workspace:top-[2.8125rem] @5xl/workspace:self-start">
        {racingLineOverlay && (
          <CoachingTrackMap
            gameId={gameId}
            alignedSet={aligned.data}
            trackId={focusLap.trackId}
            primaryLapId={primaryLapId}
            overlay={racingLineOverlay}
            cursorFrac={coachingCursorFrac}
            onCursorFrac={setCoachingCursorFrac}
          />
        )}
      </div>
      <div className="min-w-0 space-y-4">
        {personalReady && (
          <CoachingTraceChart
            line={personalReady.line}
            predictedLapTime={personalReady.predictedLapTime}
            primary={coachingTracePrimary}
            cursorFrac={coachingCursorFrac}
            onCursorFrac={setCoachingCursorFrac}
            labels={{
              title: m.racing_line_chart_title(),
              hoverHint: m.racing_line_chart_hover_hint(),
              speed: `${m.label_speed()} (${units.speedLabel})`,
              brake: `${m.label_braking()} (%)`,
              acceleration: `${m.label_acceleration()} (m/s²)`,
              delta: m.racing_line_chart_delta(),
              timeLeftOnTable: m.racing_line_chart_time_left(),
              suggestedLine: m.racing_line_map_suggested_line(),
              primaryLap: m.racing_line_trend_lap({ lap: primaryLap?.lapNumber ?? "—" }),
              formatSpeed: (metresPerSecond) => `${Math.round(units.speed(metresPerSecond))} ${units.speedLabel}`,
              formatAccel: (mps2) => `${mps2.toFixed(1)} m/s²`,
            }}
          />
        )}
        <RacingLineTrendPanel
          gameId={gameId}
          trackId={focusLap.trackId}
          carId={focusLap.carId}
          laps={displayedLaps}
          primaryLapId={primaryLapId}
          selectedCorner={selectedCorner}
          onSelectCorner={setSelectedCorner}
        />
      </div>
    </div>
  );
}
