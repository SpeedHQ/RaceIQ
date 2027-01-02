import { isPaceLap } from "@raceiq/shared/racing/lap-classification"
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { isPitCycleLap } from "@raceiq/analysis-core/racing/laps/pit-cycle"
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@raceiq/client-ui/table";
import { bestSectorLapIds } from "@raceiq/client-platform/format/lap-sectors";
import { SortableTableHead } from "@raceiq/client-ui/sortable-table-head";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { TyreCompoundIcon } from "@raceiq/client-ui/TyreCompoundIcon";
import { Button } from "@raceiq/client-ui/button";
import { formatSectorTime } from "./format";
import { FavoriteToggleButton } from "./FavoriteToggleButton";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { useGameRoute } from "@raceiq/client-platform/stores/game";
import { patchLapNotes } from "./rpc";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { exportLapsZip } from "@raceiq/client-platform/media/lap-export";
import { sortLaps, lapGap } from "./helpers";
import { NoteCell } from "./NoteCell";
import { lapPenalties } from "./RaceResultLedger";
import { useSessionResults } from "@raceiq/client-platform/hooks/session-queries";
import { SessionProcessingStatus } from "./SessionCaptureSplitStatus";
import type { LapSortKey, SessionLapTableProps } from "./types";

type ContextMenu = { x: number; y: number; lapId: number } | null;

type ClassificationLabels = Record<NonNullable<LapMeta["classification"]>, string>;

function lapClassificationLabels(): ClassificationLabels {
  return {
    pace: m.sessions_lap_classification_pace(),
    out_lap: m.sessions_lap_classification_out_lap(),
    in_lap: m.sessions_lap_classification_in_lap(),
    pit_lap: m.sessions_lap_classification_pit_lap(),
    grid_start: m.sessions_lap_classification_grid_start(),
    caution: m.sessions_lap_classification_caution(),
    reset: m.sessions_lap_classification_reset(),
  };
}

function isIncompleteLap(lap: LapMeta): boolean {
  return !lap.isValid && (lap.invalidReason === "incomplete" || lap.invalidReason === "incomplete at end of input");
}

function sortDirection(key: LapSortKey, { lapSortKey, lapSortDir }: Pick<SessionLapTableProps, "lapSortKey" | "lapSortDir">) {
  if (lapSortKey !== key) return undefined;
  return lapSortDir === "asc" ? "ascending" : "descending";
}

export function SessionLapTable({ session, laps, sectorCount, lapSortKey, lapSortDir, toggleLapSort, selectedLaps, toggleLapSelection, refreshProcessingStatus }: SessionLapTableProps & { refreshProcessingStatus: () => void }) {
  const [contextMenu, setContextMenu] = useState<ContextMenu>(null);
  const sectorLabels = Array.from({ length: sectorCount }, (_, index) => `S${index + 1}`);
  const classificationLabels = lapClassificationLabels();
  const bestSectors = useMemo(
    () =>
      bestSectorLapIds(
        laps.filter((lap) => lap.isValid && isPaceLap(lap.classification) && !isPitCycleLap(lap)),
        sectorCount,
      ).map((id, index) => laps.find((lap) => lap.id === id)?.sectorTimes?.[index]),
    [laps, sectorCount],
  );
  const hasTyreCompounds = useMemo(() => laps.some((lap) => lap.tyreCompound), [laps]);
  const penaltyOf = usePenalties(laps, session.gameId);
  const hasPenalties = laps.some((lap) => penaltyOf(lap) !== null);
  const contextLap = contextMenu ? laps.find((lap) => lap.id === contextMenu.lapId) : undefined;
  useEffect(() => {
    if (contextMenu && !contextLap) setContextMenu(null);
  }, [contextMenu, contextLap]);
  const sortedLaps = useMemo(() => sortLaps(laps, lapSortKey, lapSortDir), [laps, lapSortKey, lapSortDir]);

  return (
    <>
      <div className="ses-laps" data-session-laps>
        <Table>
          <LapTableHeader sectorLabels={sectorLabels} hasTyreCompounds={hasTyreCompounds} hasPenalties={hasPenalties} lapSortKey={lapSortKey} lapSortDir={lapSortDir} toggleLapSort={toggleLapSort} />
          <TableBody>
            {sortedLaps.map((lap) => (
              <LapRow
                key={lap.id}
                lap={lap}
                bestLapTime={session.bestLapTime ?? 0}
                sectorLabels={sectorLabels}
                bestSectors={bestSectors}
                classificationLabels={classificationLabels}
                hasTyreCompounds={hasTyreCompounds}
                hasPenalties={hasPenalties}
                penalty={penaltyOf(lap)}
                selected={selectedLaps.has(lap.id)}
                toggleLapSelection={toggleLapSelection}
                refreshProcessingStatus={refreshProcessingStatus}
                openContextMenu={setContextMenu}
              />
            ))}
          </TableBody>
        </Table>
      </div>
      {contextMenu && contextLap && <LapContextMenu lap={contextLap} position={contextMenu} close={() => setContextMenu(null)} />}
    </>
  );
}

function usePenalties(laps: readonly LapMeta[], gameId: LapMeta["gameId"]): (lap: LapMeta) => string | null {
  const sessionIds = useMemo(() => [...new Set(laps.map((lap) => lap.sessionId))], [laps]);
  const results = useSessionResults(sessionIds, gameId);
  const penalties = useMemo(() => new Map(results.flatMap((result, index) => result ? [[sessionIds[index]!, lapPenalties(result)] as const] : [])), [results, sessionIds]);
  return (lap) => penalties.get(lap.sessionId)?.get(lap.lapNumber) ?? null;
}

type LapTableHeaderProps = Pick<SessionLapTableProps, "lapSortKey" | "lapSortDir" | "toggleLapSort"> & { sectorLabels: string[]; hasTyreCompounds: boolean; hasPenalties: boolean };

function LapTableHeader({ sectorLabels, hasTyreCompounds, hasPenalties, lapSortKey, lapSortDir, toggleLapSort }: LapTableHeaderProps) {
  const sort = { lapSortKey, lapSortDir };
  return (
    <TableHeader>
      <TableRow>
        <TableHead />
        <SortableTableHead direction={sortDirection("lap", sort)} data-default={lapSortDir === "asc" ? "" : undefined} onSort={() => toggleLapSort("lap")}>{m.label_lap()}</SortableTableHead>
        <SortableTableHead direction={sortDirection("time", sort)} onSort={() => toggleLapSort("time")}>{m.label_time()}</SortableTableHead>
        <TableHead>{m.sessions_col_gap()}</TableHead>
        {sectorLabels.map((label, index) => <SortableTableHead key={label} direction={sortDirection(index, sort)} onSort={() => toggleLapSort(index)}>{label}</SortableTableHead>)}
        <TableHead className="ses-l">{m.sessions_col_lap_type()}</TableHead>
        {hasTyreCompounds && <TableHead className="ses-l">{m.label_tires()}</TableHead>}
        {hasPenalties && <TableHead className="ses-l">{m.race_result_penalty()}</TableHead>}
        <TableHead />
      </TableRow>
    </TableHeader>
  );
}

type LapRowProps = {
  lap: LapMeta;
  bestLapTime: number;
  sectorLabels: string[];
  bestSectors: (number | undefined)[];
  classificationLabels: ClassificationLabels;
  hasTyreCompounds: boolean;
  hasPenalties: boolean;
  penalty: string | null;
  selected: boolean;
  toggleLapSelection: (id: number) => void;
  refreshProcessingStatus: () => void;
  openContextMenu: (menu: ContextMenu) => void;
};

function LapRow({ lap, bestLapTime, sectorLabels, bestSectors, classificationLabels, hasTyreCompounds, hasPenalties, penalty, selected, toggleLapSelection, refreshProcessingStatus, openContextMenu }: LapRowProps) {
  const { state } = lap.processing;
  return (
    <TableRow
      data-invalid={lap.isValid ? undefined : ""}
      aria-disabled={state !== "ready" || undefined}
      aria-busy={state === "queued" || state === "processing" || undefined}
      onContextMenu={(event) => {
        event.preventDefault();
        openContextMenu({ x: event.clientX, y: event.clientY, lapId: lap.id });
      }}
    >
      <TableCell><input type="checkbox" aria-label={`${m.sessions_event_select()} ${m.label_lap()} ${lap.lapNumber}`} checked={selected} onChange={() => toggleLapSelection(lap.id)} /></TableCell>
      <TableCell>{lap.lapNumber}<SessionProcessingStatus processing={lap.processing} onRefresh={refreshProcessingStatus} /></TableCell>
      <LapTimeCells lap={lap} best={bestLapTime} />
      {sectorLabels.map((label, index) => <SectorCell key={label} value={lap.sectorTimes?.[index] ?? 0} best={bestSectors[index]} />)}
      <TableCell className="ses-l ses-dim"><LapTypeLabel lap={lap} classificationLabels={classificationLabels} /></TableCell>
      {hasTyreCompounds && <TyreCell compound={lap.tyreCompound} />}
      {hasPenalties && <TableCell className={penalty ? "ses-l text-status-danger" : "ses-l ses-dim"}>{penalty ?? "–"}</TableCell>}
      <TableCell><LapActions lap={lap} /></TableCell>
    </TableRow>
  );
}

function LapTimeCells({ lap, best }: { lap: LapMeta; best: number }) {
  const isBest = best > 0 && Math.abs(lap.lapTime - best) < 0.001;
  const gap = isBest ? m.label_best() : lapGap(lap.lapTime, best);
  return (
    <>
      <TableCell className={`ses-t ${isBest ? "ses-best" : ""}`}>{lap.lapTime > 0 ? formatLapTime(lap.lapTime) : "–"}</TableCell>
      <TableCell className="ses-dim">{isIncompleteLap(lap) ? "–" : gap}</TableCell>
    </>
  );
}

function SectorCell({ value, best }: { value: number; best: number | undefined }) {
  return <TableCell className={value > 0 && value === best ? "ses-best" : ""}>{value <= 0 ? "–" : formatSectorTime(value)}</TableCell>;
}

function LapTypeLabel({ lap, classificationLabels }: { lap: LapMeta; classificationLabels: ClassificationLabels }) {
  const classification = lap.classification == null ? m.sessions_lap_classification_unclassified() : classificationLabels[lap.classification];
  if (lap.isValid) return classification;
  if (isIncompleteLap(lap)) return m.sessions_lap_classification_incomplete();
  return <span title={[classification, lap.invalidReason].filter(Boolean).join(": ")}>{m.sessions_lap_invalid()}</span>;
}

function TyreCell({ compound }: { compound: LapMeta["tyreCompound"] }) {
  return <TableCell className="ses-l ses-dim">{compound ? <TyreCompoundIcon compound={compound} /> : "–"}</TableCell>;
}

function LapActions({ lap }: { lap: LapMeta }) {
  const gameRoute = useGameRoute();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const telemetryRemoved = lap.telemetryAvailable === false;
  return (
    <div className="ses-lap-act">
      <div className="ses-lap-extra" data-quiet={lap.notes || lap.isFavorite ? undefined : ""}>
        <NoteCell
          emptyAsIcon
          value={lap.notes ?? undefined}
          onSave={(notes) => {
            void patchLapNotes(lap.id, notes || null);
            void queryClient.invalidateQueries({ queryKey: queryKeys.laps });
          }}
        />
        <span className="ses-star"><FavoriteToggleButton target="lap" id={lap.id} isFavorite={Boolean(lap.isFavorite)} /></span>
      </div>
      <Button
        className="ses-btn"
        disabled={telemetryRemoved || lap.processing.state !== "ready"}
        title={telemetryRemoved ? m.sessions_raw_telemetry_removed() : undefined}
        onClick={() => void navigate({ to: `${gameRoute}/sessions/${lap.sessionId}/replay/${lap.id}` as never })}
      >
        {m.sessions_replay_lap()}
      </Button>
    </div>
  );
}

function LapContextMenu({ lap, position, close }: { lap: LapMeta; position: { x: number; y: number }; close: () => void }) {
  return (
    <>
      <Button
        type="button"
        aria-label={m.common_close()}
        className="fixed inset-0 z-40 cursor-default"
        onClick={close}
        onContextMenu={(event) => {
          event.preventDefault();
          close();
        }}
      />
      <div className="fixed z-50 bg-app-surface border border-app-border rounded shadow-lg py-1 text-sm" style={{ left: position.x, top: position.y }}>
        {lap.telemetryAvailable !== false && <LapMenuActions lap={lap} close={close} />}
      </div>
    </>
  );
}

function LapMenuActions({ lap, close }: { lap: LapMeta; close: () => void }) {
  const queryClient = useQueryClient();
  const captureNotReady = lap.source !== "motec" && lap.standaloneCaptureReady === false;
  return (
    <>
      <Button
        variant="app-ghost"
        size="app-sm"
        disabled={lap.processing.state !== "ready"}
        className="w-full !justify-start !rounded-none !px-3 !py-1.5 text-left text-app-text hover:bg-app-surface-hover"
        onClick={async () => {
          if (lap.processing.state !== "ready") return;
          const response = await authenticatedFetch(`/api/laps/${lap.id}/recheck`, { method: "POST" });
          const data = await response.json();
          console.log("[Recheck]", data);
          await queryClient.invalidateQueries({ queryKey: queryKeys.laps });
          await queryClient.invalidateQueries({ queryKey: queryKeys.userTunes });
          close();
        }}
      >
        {m.sessions_recheck_validity()}
      </Button>
      <Button
        variant="app-ghost"
        size="app-sm"
        disabled={captureNotReady}
        title={captureNotReady ? m.sessions_export_capture_not_ready() : undefined}
        className="w-full !justify-start !rounded-none !px-3 !py-1.5 text-left text-app-text hover:bg-app-surface-hover"
        onClick={async () => {
          close();
          try {
            await exportLapsZip({ lapIds: [lap.id] });
          } catch (error) {
            window.alert(error instanceof Error ? error.message : String(error));
          }
        }}
      >
        {m.sessions_export_lap()}
      </Button>
      {captureNotReady && (
        <p className="max-w-64 px-3 py-1 text-xs text-app-text/90" role="status">{m.sessions_export_capture_not_ready()}</p>
      )}
    </>
  );
}
