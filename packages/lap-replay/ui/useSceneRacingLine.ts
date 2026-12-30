import { useEffect, useMemo } from "react";
import type { ReplaySession } from "@raceiq/lap-replay-contracts";
import { useLapRacingLine, usePersonalRacingLine } from "@raceiq/client-platform/hooks/racing-line";
import type { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import type { getLocale } from "@raceiq/client-platform/runtime";
import { RACING_LINE_GAMES, type PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { TrackMapBoundaries } from "../contracts/host"
import { personalLineMarkers } from "./racing-line/personal-line-markers";
import type { PersonalLineScene } from "./spectate-scene-worker-protocol";
import { useSceneMode } from "./useSceneMode";

export type RacingLineMode = "off" | "track" | "generated" | "personal";
const RACING_LINE_MODES: readonly RacingLineMode[] = ["off", "track", "generated", "personal"];

function personalLineStatus(line: PersonalRacingLine | undefined): string {
  if (!line || line.status === "computing") return m.racing_line_status_computing();
  if (line.status === "ready") return m.racing_line_overlay_label();
  if (line.status === "insufficient-data") return line.reason === "too-few-laps" ? m.racing_line_status_too_few_laps() : m.racing_line_status_insufficient_data();
  if (line.reason === "unsupported-game") return m.racing_line_status_unsupported_game();
  return line.reason === "no-track-boundaries" ? m.racing_line_status_no_track_boundaries() : m.racing_line_status_coordinate_mismatch();
}

/** RaceIQ's own line, for tracks where the game brings a different one. */
function generatedLineBeside(boundaries: TrackMapBoundaries | null | undefined) {
  return boundaries?.raceLineSource === "game" && (boundaries.generatedRaceLine?.length ?? 0) > 1 ? boundaries.generatedRaceLine : null;
}

/** The driver's lap to draw a personal line for; opponents and comparisons have none. */
function personalLineLap(pair: ReplaySession) {
  const { lapA } = pair.comparison;
  if (pair.b || "kind" in lapA) return null;
  return (RACING_LINE_GAMES as readonly string[]).includes(pair.gameId) ? lapA : null;
}
type PersonalLap = ReturnType<typeof personalLineLap>;

/** The saved choice, or the nearest one this lap and track can show. */
function shownLineMode(stored: RacingLineMode, available: readonly RacingLineMode[]): RacingLineMode {
  if (available.includes(stored)) return stored;
  return stored === "generated" ? "track" : "off";
}

/** Which line the driver chose among those this lap and track offer. */
export function useRacingLineMode(pair: ReplaySession, boundaries: TrackMapBoundaries | null | undefined, personalLineRequest: number) {
  const { lapA } = pair.comparison;
  const generatedRaceLine = generatedLineBeside(boundaries);
  const opponentReplay = pair.b === null && "kind" in lapA && lapA.kind === "opponent";
  const [storedLineMode, setLineMode] = useSceneMode<RacingLineMode>(opponentReplay ? "spectate-opponent-racing-line-mode" : "spectate-racing-line-mode", opponentReplay ? "track" : "off", RACING_LINE_MODES);
  const personalLap = personalLineLap(pair);
  useEffect(() => {
    if (personalLineRequest > 0 && personalLap) setLineMode("personal");
    // Only a new page selection switches the line; a later lap keeps the driver's choice.
  }, [personalLineRequest]);
  const unavailable = { off: false, track: false, generated: generatedRaceLine === null, personal: personalLap === null };
  const lineModes = RACING_LINE_MODES.filter((mode) => !unavailable[mode]);
  return { generatedRaceLine, personalLap, lineModes, lineMode: shownLineMode(storedLineMode, lineModes), setLineMode };
}

function lineLabel(mode: RacingLineMode, personalLine: PersonalRacingLine | undefined): string {
  if (mode === "off") return m.racing_line_off();
  if (mode === "track") return m.overlay_racing_line();
  if (mode === "generated") return m.generated_racing_line_label();
  return personalLine?.status === "ready" ? m.racing_line_overlay_label() : `${m.racing_line_overlay_label()}: ${personalLineStatus(personalLine)}`;
}

/** The driver's optimal line with its marks, once it is chosen and computed. */
export function usePersonalLine(pair: ReplaySession, personalLap: PersonalLap, lineMode: RacingLineMode, units: ReturnType<typeof useUnits>, locale: ReturnType<typeof getLocale>) {
  const personalQuery = usePersonalRacingLine(pair.gameId, personalLap?.trackId, personalLap?.carId);
  const lapLineQuery = useLapRacingLine(pair.gameId, personalLap?.id, personalQuery.data?.status === "ready" ? personalQuery.data.basis.lapSetHash : undefined);
  const personalLineOn = lineMode === "personal" && personalQuery.data?.status === "ready";
  const personalScene = useMemo<PersonalLineScene | null>(() => {
    const data = personalQuery.data;
    if (!personalLineOn || data?.status !== "ready") return null;
    const lapLine = lapLineQuery.data?.status === "ready" ? lapLineQuery.data : null;
    return {
      line: data.line,
      markers: personalLineMarkers(data.corners, lapLine?.corners ?? [], units, locale),
      excursions: lapLine ? lapLine.excursions.filter((excursion) => excursion.maxWheelsOut >= 2) : [],
    };
  }, [personalLineOn, personalQuery.data, lapLineQuery.data, units, locale]);
  return { personalLineOn, personalScene, lineLabel: lineLabel(lineMode, personalQuery.data) };
}
