import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { useNavigate } from "@tanstack/react-router";
import { formatList } from "./format";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { getLocale } from "@raceiq/client-platform/runtime";
import { useGameRoute } from "@raceiq/client-platform/stores/game";
import { useCountLabels } from "./useCountLabels";

export type SessionSelectionTrayProps = {
  sessions: SessionMeta[];
  allLaps: LapMeta[];
  trackNames: Record<string, string>;
  selectedSessions: Set<number>;
  selectedLaps: Set<number>;
  clearSelection: () => void;
  exporting: boolean;
  runExport: (selection: { lapIds?: number[]; sessionIds?: number[] }) => void;
  openCleanup: () => void;
  confirmDelete: boolean;
  setConfirmDelete: (confirm: boolean) => void;
  deleteSelected: () => void;
  isDeleting: boolean;
};

/** The two laps Compare would open, or why it cannot. */
function comparison(selectedCount: number, laps: LapMeta[], sessions: SessionMeta[]) {
  if (selectedCount !== 2 || laps.length !== 2) return { state: selectedCount === 1 ? "pick" : "count" } as const;
  const [lapA, lapB] = laps as [LapMeta, LapMeta];
  const sessionA = sessions.find((session) => session.id === lapA.sessionId);
  const sessionB = sessions.find((session) => session.id === lapB.sessionId);
  if (!sessionA || !sessionB || sessionA.trackId !== sessionB.trackId) return { state: "track" } as const;
  if (lapA.telemetryAvailable === false || lapB.telemetryAvailable === false) return { state: "raw" } as const;
  if ([lapA, lapB, sessionA, sessionB].some(({ processing }) => processing.state !== "ready")) return { state: "processing" } as const;
  return { state: "ready", search: { track: sessionA.trackId, carA: sessionA.carId, carB: sessionB.carId, lapA: lapA.id, lapB: lapB.id } } as const;
}

export function SessionSelectionTray(props: SessionSelectionTrayProps) {
  const counts = useCountLabels();
  const { selectedSessions, selectedLaps, confirmDelete, setConfirmDelete, deleteSelected, isDeleting, openCleanup, clearSelection } = props;
  if (selectedLaps.size === 0 && selectedSessions.size === 0) return null;
  const items = [...(selectedSessions.size > 0 ? [counts.sessions(selectedSessions.size)] : []), ...(selectedLaps.size > 0 ? [counts.laps(selectedLaps.size)] : [])];
  const heading = m.sessions_selected({ items: formatList(items, getLocale()) });
  if (confirmDelete) {
    return (
      <div className="ses-tray">
        <p role="status">{heading}<small>{m.sessions_delete_warning()}</small></p>
        <Button className="ses-btn ses-danger" onClick={deleteSelected} disabled={isDeleting}>{isDeleting ? m.common_loading() : m.sessions_delete_permanent()}</Button>
        <Button className="ses-btn" onClick={() => setConfirmDelete(false)} disabled={isDeleting}>{m.common_cancel()}</Button>
      </div>
    );
  }
  return (
    <div className="ses-tray">
      <LapActions {...props} heading={heading} />
      {selectedSessions.size > 0 && <Button className="ses-btn" onClick={openCleanup}>{m.sessions_free_up_space()}</Button>}
      <Button className="ses-btn ses-danger" onClick={() => setConfirmDelete(true)}>{m.common_delete()}</Button>
      <Button className="ses-btn" onClick={clearSelection} disabled={isDeleting}>{m.sessions_clear_selection()}</Button>
    </div>
  );
}

function LapActions({ sessions, allLaps, trackNames, selectedLaps, exporting, runExport, heading }: SessionSelectionTrayProps & { heading: string }) {
  const gameRoute = useGameRoute();
  const navigate = useNavigate();
  if (selectedLaps.size === 0) return <p role="status">{heading}</p>;
  const laps = allLaps.filter((lap) => selectedLaps.has(lap.id));
  const exportable = laps.filter((lap) => lap.telemetryAvailable !== false);
  const isExportBlocked = exportable.some((lap) => lap.source !== "motec" && lap.standaloneCaptureReady === false);
  const orderedLaps = [...selectedLaps].flatMap((id) => laps.find((lap) => lap.id === id) ?? []);
  const compare = comparison(selectedLaps.size, orderedLaps, sessions);
  const hints = {
    pick: m.sessions_compare_pick,
    count: m.sessions_compare_count,
    track: m.sessions_compare_track,
    raw: m.sessions_compare_raw,
    processing: m.recording_processing_running,
    ready: () => m.sessions_compare_same_track({ track: trackNames[orderedLaps[0]!.trackId] ?? orderedLaps[0]!.trackId }),
  };
  return (
    <>
      <p role="status">{heading}<small>{hints[compare.state]()}</small>{isExportBlocked && <small>{m.sessions_export_capture_not_ready()}</small>}</p>
      <Button
        className="ses-btn ses-pri"
        disabled={compare.state !== "ready"}
        onClick={() => { if (compare.state === "ready") void navigate({ to: `${gameRoute}/compare` as never, search: compare.search as never }); }}
      >
        {m.sessions_compare_laps()}
      </Button>
      {exportable.length > 0 && (
        <Button className="ses-btn" disabled={exporting || isExportBlocked} onClick={() => runExport({ lapIds: exportable.map((lap) => lap.id) })}>
          {exporting ? m.common_loading() : m.label_export()}
        </Button>
      )}
    </>
  );
}
