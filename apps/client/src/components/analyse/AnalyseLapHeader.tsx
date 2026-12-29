import { memo, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getLocale } from "@raceiq/client-platform/runtime";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { ArrowLeft, ChevronDown, Download, FileDown, NotebookPen, Sparkles, Trash2 } from "lucide-react";
import type { LapMeta, ProcessingMetadata, SessionOwnership } from "@raceiq/shared/racing/sessions/types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { DockAction } from "@raceiq/lap-replay/ui";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { useMotecTargets, type MotecTargetInfo } from "@raceiq/client-platform/hooks/catalog-queries";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { FavoriteToggleButton, MotecBadge, MotecImportModal, OwnershipChoice } from "@raceiq/sessions-page/ui";
import { ProcessingStatus } from "@raceiq/client-ui/ProcessingStatus";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";

function buildAnalyseLapOption(lap: LapMeta, locale?: "en" | "de") {
  return {
    value: String(lap.id),
    label: m.analyse_lap_option({ lap: lap.lapNumber, time: formatLapTime(lap.lapTime), ownership: lap.ownership === "others" ? m.import_ownership_others({}, { locale }) : m.import_ownership_mine({}, { locale }), invalid: !lap.isValid ? " ✕" : "" }),
  };
}
import { DropdownMenu } from "@raceiq/client-ui/DropdownMenu";
import { NoteModal } from "@raceiq/client-ui/NoteModal";
import { DataGuideModal } from "./DataGuideModal";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
const PILL_CLASS = "h-9.5 !rounded-full !border-transparent bg-app-card px-3.75 text-app-text hover:bg-app-card-raised";
const PICKER_CLASS = "h-9.5 min-w-0 rounded-full border-transparent bg-app-card pl-1.5 hover:bg-app-card-raised dark:bg-app-card [&_input]:text-ellipsis";
const ROW_PICKER_CLASS = `${PICKER_CLASS} w-full @3xl/workspace:w-48`;

interface Props {
  gameId: GameId;
  onBack?: () => void;
  sessionFocused?: boolean;
  onAnalyseSession?: () => void;
  panelHeaderRef: Ref<HTMLDivElement>;
  report: ReactNode;
  /** Spectate dock page actions, listed in this header's Actions menu. */
  dockActions: readonly DockAction[];
  // Selection state
  selectedTrack: string | null;
  selectedCar: string | null;
  selectedLapId: number | null;
  selectedLap: LapMeta | undefined;
  trackNames: Record<string, string>;
  carNames: Record<string, string>;
  tracks: [string, number][];
  carsForTrack: [string, number][];
  filteredLaps: LapMeta[];
  // Tune state
  hasTelemetry: boolean;
  hasF1Setup: boolean;
  availableTunes: { id: number; name: string }[] | undefined;
  tunePending: boolean;
  // UI state
  loading: boolean;
  processingLoading: boolean;
  onRefreshProcessing: () => void;
  analyseSessionProcessing?: ProcessingMetadata;
  sessionProcessingLoading?: boolean;
  // Callbacks
  onTrackChange: (v: string | null) => void;
  onCarChange: (v: string | null) => void;
  onLapChange: (v: number | null) => void;
  onTuneChange: (tuneId: number | null) => void;
  onViewTune: (tuneId: number) => void;
  onShowSetup: () => void;
  onExport: () => void;
  onExportBin: () => void;
  onImportBin: (file: File) => void;
  exportingBin: boolean;
  importingBin: boolean;
  ownership: SessionOwnership;
  onOwnershipChange: (value: SessionOwnership) => void;
  onDeleteLap: () => void;
  onNotesChange: (notes: string) => void;
}

export const AnalyseLapHeader = memo(function AnalyseLapHeader({
  gameId,
  onBack,
  sessionFocused,
  onAnalyseSession,
  panelHeaderRef,
  report,
  dockActions,
  selectedTrack,
  selectedCar,
  selectedLapId,
  selectedLap,
  trackNames,
  carNames,
  tracks,
  carsForTrack,
  filteredLaps,
  hasTelemetry,
  hasF1Setup,
  availableTunes,
  tunePending,
  loading,
  processingLoading,
  onRefreshProcessing,
  analyseSessionProcessing,
  sessionProcessingLoading = false,
  onTrackChange,
  onCarChange,
  onTuneChange,
  onViewTune,
  onLapChange,
  onShowSetup,
  onExport,
  onExportBin,
  onImportBin,
  exportingBin,
  importingBin,
  ownership,
  onOwnershipChange,
  onDeleteLap,
  onNotesChange,
}: Props) {
  const [guideOpen, setGuideOpen] = useState(false);
  const [motecOpen, setMotecOpen] = useState(false);
  const { data: targets } = useMotecTargets();
  const motecTarget: MotecTargetInfo | undefined = targets?.find((target) => target.gameId === gameId);
  const queryClient = useQueryClient();
  const [noteOpen, setNoteOpen] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);
  const trackOptions = useMemo(() => tracks.map(([trackId, count]) => ({ value: trackId, label: `${trackNames[trackId] || `Track ${trackId}`} (${count})` })), [trackNames, tracks]);
  const carOptions = useMemo(() => carsForTrack.map(([carId, count]) => ({ value: carId, label: `${carNames[carId] || `Car ${carId}`} (${count})` })), [carNames, carsForTrack]);
  const lapOptions = useMemo(() => {
    const sessions = new Map<number, LapMeta[]>();
    for (const lap of filteredLaps) {
      const sessionLaps = sessions.get(lap.sessionId);
      if (sessionLaps) sessionLaps.push(lap);
      else sessions.set(lap.sessionId, [lap]);
    }
    return filteredLaps.map((lap) => {
      const sessionLaps = sessions.get(lap.sessionId) ?? [lap];
      const sessionDate = parseUtcTimestamp(sessionLaps[sessionLaps.length - 1].createdAt);
      const sessionLabel = m.analyse_session_group({ date: sessionDate.toLocaleDateString(getLocale()), time: sessionDate.toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" }), count: sessionLaps.length });
      const processing = lap.processing;
      const status = processing?.state === "queued" ? m.recording_processing_queued()
        : processing?.state === "processing" ? m.recording_processing_running()
          : processing?.state === "failed" ? m.recording_processing_failed({ error: processing.error })
            : processing?.state == null ? m.recording_processing_loading()
              : "";
      const option = buildAnalyseLapOption(lap);
      return { ...option, label: status ? `${option.label} — ${status}` : option.label, group: sessionLabel, disabled: processing?.state !== "ready" };
    });
  }, [filteredLaps]);
  const [pendingImport, setPendingImport] = useState<File | null>(null);
  return (
    <>
      <div data-replay-page-header="" className="flex shrink-0 flex-wrap items-center gap-2.5 px-4 py-3.5 @4xl/workspace:px-7">
        {onBack && (
          <Button variant="app-outline" size="icon-sm" onClick={onBack} aria-label={m.label_sessions()} title={m.label_sessions()} className={`${PILL_CLASS} w-9.5 !px-0`}>
            <ArrowLeft aria-hidden="true" className="size-4" />
          </Button>
        )}
        {sessionFocused && (
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="min-w-0 text-app-visualization-emphasis leading-tight font-semibold tracking-tight text-app-text">{selectedLap?.freeRoamRun?.routeName ?? trackNames[selectedTrack ?? ""] ?? selectedLap?.trackId ?? ""}</h1>
            <span className="min-w-0 text-app-subtext text-app-text-muted">{carNames[selectedCar ?? ""] ?? selectedLap?.carId ?? ""}</span>
          </div>
        )}
        {!sessionFocused && (
          <>
            {/* Track selector */}
            <SearchSelect
              value={selectedTrack != null ? String(selectedTrack) : ""}
              onChange={(v) => onTrackChange(v ? tracks.find(([key]) => String(key) === v)?.[0] ?? null : null)}
              options={trackOptions}
              placeholder={m.analyse_search_tracks_placeholder()}
              className={ROW_PICKER_CLASS}
              fallbackLabel={selectedTrack != null ? trackNames[selectedTrack] || `Track ${selectedTrack}` : undefined}
            />
            <SearchSelect
              value={selectedCar != null ? String(selectedCar) : ""}
              onChange={(v) => onCarChange(v ? carsForTrack.find(([key]) => String(key) === v)?.[0] ?? null : null)}
              options={carOptions}
              placeholder={m.analyse_search_cars_placeholder()}
              disabled={selectedTrack == null}
              className={ROW_PICKER_CLASS}
              fallbackLabel={selectedCar != null ? carNames[selectedCar] || `Car ${selectedCar}` : undefined}
            />
          </>
        )}
        <div className="flex min-w-0 max-w-full items-center gap-2">
          <SearchSelect
            value={selectedLapId != null ? String(selectedLapId) : ""}
            onChange={(v) => onLapChange(v ? Number(v) : null)}
            options={lapOptions}
            placeholder={m.analyse_search_laps_placeholder()}
            disabled={selectedCar == null}
            className={`${PICKER_CLASS} w-52`}
            fallbackLabel={selectedLap ? buildAnalyseLapOption(selectedLap).label : selectedLapId != null ? `Lap ${selectedLapId}` : undefined}
            ariaLabel={m.analyse_search_laps_placeholder()}
          />
          {selectedLapId != null && <ProcessingStatus processing={selectedLap?.processing} loading={processingLoading} onRefresh={onRefreshProcessing} />}
          {selectedLap && <FavoriteToggleButton target="lap" id={selectedLap.id} isFavorite={Boolean(selectedLap.isFavorite)} />}
          {selectedLapId != null && selectedLap?.source === "motec" && <MotecBadge />}
        </div>

        {/* Tune / setup controls.
          F1 25 laps capture the full car setup on-packet, surfaced via the
          Car Setup modal — the Forza-style tune picker doesn't apply there,
          so we hide it and render only the Car Setup button. */}
        {selectedLapId && (hasTelemetry || hasF1Setup) && (
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-app-subtext">
            {hasF1Setup ? (
              <Button variant="app-outline" size="app-md" onClick={onShowSetup} className={PILL_CLASS}>
                {m.analyse_car_setup_button()}
              </Button>
            ) : (
              <>
                <SearchSelect
                  value={selectedLap?.tuneId != null ? String(selectedLap.tuneId) : ""}
                  onChange={(value) => onTuneChange(value ? Number.parseInt(value, 10) : null)}
                  options={[
                    { value: "", label: m.analyse_no_tune() },
                    ...(availableTunes?.map((tune) => ({ value: String(tune.id), label: tune.name })) ?? []),
                  ]}
                  placeholder={m.analyse_no_tune()}
                  ariaLabel={m.analyse_tune_label()}
                  disabled={tunePending}
                  className={`${PICKER_CLASS} w-36`}
                />
                {selectedLap?.tuneId != null && (
                  <Button variant="app-outline" size="app-md" onClick={() => onViewTune(selectedLap.tuneId as number)} className={PILL_CLASS}>
                    {m.label_view()}
                  </Button>
                )}
                {tunePending && <span className="text-xs text-app-text-muted animate-pulse">{m.common_saving()}</span>}
              </>
            )}
          </div>
        )}
        <div className="order-1 flex w-full min-w-0 flex-wrap items-center justify-between gap-2.5">
          <div ref={panelHeaderRef} data-replay-panel-header="" className="flex min-w-0 max-w-full empty:hidden" />
          {report}
        </div>

        {noteOpen && (
          <NoteModal
            value={selectedLap?.notes}
            onSave={(v) => {
              onNotesChange(v);
              setNoteOpen(false);
            }}
            onClose={() => setNoteOpen(false)}
          />
        )}
        <div className="flex w-full flex-wrap items-center gap-2 @3xl/workspace:ml-auto @3xl/workspace:w-auto">
          {selectedLapId != null && (
            <Button
              variant="app-outline"
              size="app-md"
              onClick={() => setNoteOpen(true)}
              className={`${PILL_CLASS} ${selectedLap?.notes ? "!text-app-accent" : ""}`}
              title={selectedLap?.notes || m.analyse_add_notes_button()}
            >
              <NotebookPen className="size-3.5" />
              {selectedLap?.notes ? m.analyse_notes_button() : m.analyse_add_notes_button()}
            </Button>
          )}
          {hasTelemetry && (
            <Button variant="app-outline" size="app-md" onClick={() => setGuideOpen(true)} className={PILL_CLASS}>
              {m.analyse_guide_button()}
            </Button>
          )}
          <input
            ref={importInputRef}
            type="file"
            accept=".bin,.gz,.bin.gz,.ibt"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                if (file.name.toLowerCase().endsWith(".ibt")) onImportBin(file);
                else setPendingImport(file);
              }
              e.target.value = "";
            }}
          />
          <DropdownMenu
            trigger={
              <Button variant="app-outline" size="app-md" disabled={exportingBin || importingBin} data-lap-actions="" className={PILL_CLASS}>
                {exportingBin ? m.analyse_exporting() : importingBin ? m.analyse_importing() : m.label_actions()}
                <ChevronDown className="size-3.5" />
              </Button>
            }
            items={[
              ...(selectedLapId != null || onAnalyseSession
                ? [
                    {
                      key: "analyse-session",
                      label: m.sessions_analyse_session(),
                      icon: <Sparkles className="size-3.5" />,
                      disabled: !onAnalyseSession,
                      onClick: () => onAnalyseSession?.(),
                    },
                  ]
                : []),
              ...(selectedLapId != null
                ? [
                    {
                      key: "delete-lap",
                      label: m.common_delete(),
                      icon: <Trash2 className="size-3.5" />,
                      onClick: onDeleteLap,
                      className: "text-status-danger hover:text-status-danger/80",
                    },
                  ]
                : []),
              ...(hasTelemetry
                ? [
                    {
                      key: "export-csv",
                      label: m.analyse_export_csv_button(),
                      icon: <FileDown className="size-3.5" />,
                      onClick: onExport,
                    },
                  ]
                : []),
              ...(selectedLapId != null && hasTelemetry
                ? [
                    {
                      key: "export-bin",
                      label: m.analyse_export_bin_button(),
                      icon: <Download className="size-3.5" />,
                      onClick: onExportBin,
                      disabled: exportingBin,
                    },
                  ]
                : []),
              ...(dockActions.length ? [{ key: "dock-separator", type: "separator" as const }, ...dockActions] : []),
            ]}
          />
          {loading && <span className="text-xs text-app-text-muted animate-pulse">{m.common_loading()}</span>}
          {analyseSessionProcessing != null || sessionProcessingLoading ? (
            <ProcessingStatus processing={analyseSessionProcessing} loading={sessionProcessingLoading} onRefresh={onRefreshProcessing} />
          ) : null}
        </div>
      </div>
      {pendingImport && (
        <Dialog open onOpenChange={(open) => !open && setPendingImport(null)}>
          <DialogContent size="sm">
            <DialogHeader>
              <DialogTitle>{m.analyse_choose_ownership()}</DialogTitle>
            </DialogHeader>
            <OwnershipChoice value={ownership} onChange={onOwnershipChange} disabled={importingBin} />
            <DialogFooter>
              <Button variant="app-ghost" size="app-sm" disabled={importingBin} onClick={() => setPendingImport(null)}>
                {m.common_cancel()}
              </Button>
              <Button
                variant="app-primary"
                size="app-sm"
                disabled={importingBin}
                onClick={() => {
                  const file = pendingImport;
                  setPendingImport(null);
                  onImportBin(file);
                }}
              >
                {m.analyse_import_button()}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {guideOpen && <DataGuideModal onClose={() => setGuideOpen(false)} />}
      {motecOpen && motecTarget && (
        <MotecImportModal
          target={motecTarget}
          onClose={() => setMotecOpen(false)}
          onImported={() => {
            queryClient.invalidateQueries({ queryKey: ["laps"] });
            queryClient.invalidateQueries({ queryKey: ["sessions"] });
            queryClient.invalidateQueries({ queryKey: queryKeys.userTunes });
          }}
        />
      )}
    </>
  );
});
