import { useMemo, useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";

import type { ExperimentVersion } from "../../contracts";
import { m } from "@raceiq/client-platform/messages";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import { useImportLaps, useImportableLaps } from "../queries/experiments";
import { filterLapRows, importableLapRow, type ImportableLapRow, type ValidityFilter } from "./importable-lap-rows";
import { toggled } from "./toggled";

const UNKNOWN_SETUP_KEY = "__unknown__";

/**
 * "Add laps from history" modal (design Phase 6, Mode B / collect) — lists
 * laps matching this session's game/car/track that aren't stamped to any
 * experiment yet, lets the user multiselect a batch, then posts them via
 * `POST /:id/import-laps`.
 *
 * F1 laps each carry their own in-car setup, so there's no manual target
 * picker for F1: the server auto-sorts the batch into setups (matching
 * fingerprints merge into the same version, new ones become new versions).
 * The modal instead offers a "group by setup" view driven by the
 * `setupFingerprint`/`setupSummary` fields the server attaches per lap.
 *
 * ACC/AC-Evo laps carry whatever setup was on disk when they were driven,
 * which may not match the target version's setup file, so those keep the
 * manual target picker plus a generic consistency warning.
 */
export function ImportLapsModal({ gameId, sessionId, tests, onClose }: { gameId: GameId; sessionId: number; tests: ExperimentVersion[]; onClose: () => void }) {
  const isF1 = gameId === "f1-2025";
  const { data: importable, isLoading, isError: importableError } = useImportableLaps(sessionId);
  const importLaps = useImportLaps();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [targetTestId, setTargetTestId] = useState<string>("");
  const [groupBySetup, setGroupBySetup] = useState<boolean>(true);
  const [search, setSearch] = useState("");
  const [validity, setValidity] = useState<ValidityFilter>("all");
  const [error, setError] = useState<string | null>(null);

  const rows = useMemo(() => (importable ?? []).map(importableLapRow), [importable]);
  const visibleRows = useMemo(() => filterLapRows(rows, search, validity), [rows, search, validity]);
  const selectedIds = useMemo(() => rows.filter(({ lap }) => selected.has(lap.id)).map(({ lap }) => lap.id), [rows, selected]);

  const groups = useMemo(() => {
    if (!isF1) return null;
    const map = new Map<string, { key: string; summary: string; rows: ImportableLapRow[] }>();
    for (const row of visibleRows) {
      const { lap } = row;
      const key = lap.setupFingerprint ?? UNKNOWN_SETUP_KEY;
      const summary = lap.setupFingerprint ? (lap.setupSummary ?? m.tunes_unknown_setup()) : m.tunes_unknown_setup();
      const existing = map.get(key);
      if (existing) existing.rows.push(row);
      else map.set(key, { key, summary, rows: [row] });
    }
    return Array.from(map.values());
  }, [isF1, visibleRows]);

  const toggle = (id: number) => {
    setSelected((prev) => toggled(prev, id));
  };

  const allSelected = (rows: ImportableLapRow[]) => rows.length > 0 && rows.every(({ lap }) => selected.has(lap.id));

  const toggleRows = (rows: ImportableLapRow[]) => {
    const deselect = allSelected(rows);
    setSelected((prev) => {
      const next = new Set(prev);
      for (const { lap } of rows) {
        if (deselect) next.delete(lap.id);
        else next.add(lap.id);
      }
      return next;
    });
  };

  const clearFilters = () => {
    setSearch("");
    setValidity("all");
  };

  const submit = async () => {
    if (selectedIds.length === 0) return;
    setError(null);
    try {
      await importLaps.mutateAsync({
        sessionId,
        lapIds: selectedIds,
        experimentVersionId: isF1 ? null : targetTestId ? Number(targetTestId) : null,
      });
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : m.tunes_import_laps_error());
    }
  };

  const showSetupWarning = (gameId === "acc" || gameId === "ac-evo" || gameId === "lmu") && selectedIds.length > 0;

  const renderLapRow = ({ lap, time, recordedAt }: ImportableLapRow) => (
    <label key={lap.id} className="flex items-center gap-2 px-3 py-1.5 text-xs cursor-pointer hover:bg-app-surface-hover/60">
      <input type="checkbox" checked={selected.has(lap.id)} onChange={() => toggle(lap.id)} />
      <span className="text-app-text tabular-nums">{time}</span>
      <span className="text-app-text-dim">{lap.isValid ? m.tunes_valid() : m.tunes_invalid()}</span>
      {lap.tuneName && <span className="text-app-text-dim truncate">{lap.tuneName}</span>}
      <span className="ml-auto text-app-text-muted">{recordedAt}</span>
    </label>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="wide" showCloseButton={false} overlayClassName="bg-app-bg/60">
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold text-app-text">{m.tunes_add_laps_from_history()}</DialogTitle>
          <DialogDescription className="text-xs text-app-text-dim">{m.tunes_import_laps_description()}</DialogDescription>
        </DialogHeader>

        {isF1 ? (
          <div className="text-xs text-app-text-dim bg-app-bg/60 border border-app-border rounded px-3 py-2">
            {m.tunes_f1_import_laps_note()}
          </div>
        ) : (
          <label className="flex flex-col gap-1">
            <span className="text-app-compact text-app-text-muted uppercase tracking-wider">{m.tunes_attach_to()}</span>
            <select value={targetTestId} onChange={(e) => setTargetTestId(e.target.value)} className="bg-app-bg border border-app-border rounded px-2 py-1.5 text-xs">
              <option value="">{m.tunes_session_baseline()}</option>
              {tests.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
        )}

        {showSetupWarning && (
          <div className="text-xs text-status-warning bg-status-warning/10 border border-status-warning/30 rounded px-3 py-2">
            {m.tunes_import_laps_setup_warning()}
          </div>
        )}

        {rows.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <AppInput type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={m.tunes_search_laps()} aria-label={m.tunes_search_laps()} className="min-w-0 flex-1 basis-48" />
            <ToggleGroup03
              ariaLabel={m.tunes_lap_validity()}
              options={[
                { value: "all", label: m.browser_all() },
                { value: "valid", label: m.tunes_valid() },
                { value: "invalid", label: m.tunes_invalid() },
              ]}
              value={validity}
              onValueChange={(value) => setValidity(value as ValidityFilter)}
            />
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-x-3 text-app-compact text-app-text-muted uppercase tracking-wider">
          <span>{m.tunes_importable_laps({ count: rows.length })}</span>
          <div className="flex items-center gap-3 normal-case">
            {rows.length > 0 && <span>{m.tunes_laps_selected({ count: selectedIds.length })}</span>}
            {isF1 && (
              <Button variant="app-ghost" size="app-sm" onClick={() => setGroupBySetup((v) => !v)} className="!px-0 text-app-text-dim hover:text-app-text">
                {groupBySetup ? m.tunes_ungroup() : m.tunes_group_by_setup()}
              </Button>
            )}
            {rows.length > 0 && (
              <Button variant="app-ghost" size="app-sm" onClick={() => toggleRows(visibleRows)} disabled={visibleRows.length === 0} className="!px-0 text-app-text-dim hover:text-app-text">
                {allSelected(visibleRows) ? m.tunes_deselect_visible() : m.tunes_select_visible()}
              </Button>
            )}
          </div>
        </div>

        <div className="flex-1 min-h-[120px] overflow-y-auto border border-app-border rounded divide-y divide-app-border">
          {isLoading && <div className="text-xs text-app-text-dim p-3">{m.review_loading()}</div>}
          {importableError && (
            <div role="alert" className="text-xs text-status-danger p-3">
              {m.tunes_load_importable_laps_error()}
            </div>
          )}
          {!isLoading && !importableError && rows.length === 0 && <div className="text-xs text-app-text-dim p-3">{m.tunes_no_importable_laps()}</div>}
          {!importableError && rows.length > 0 && visibleRows.length === 0 && (
            <div className="flex flex-wrap items-center gap-3 p-3 text-xs text-app-text-dim">
              <span role="status">{m.tunes_no_matching_laps()}</span>
              <Button variant="app-outline" size="app-sm" onClick={clearFilters}>
                {m.sessions_clear_filters()}
              </Button>
            </div>
          )}
          {!isLoading && !importableError && isF1 && groupBySetup && groups
            ? groups.map((g) => {
                return (
                  <div key={g.key}>
                    <label className="flex items-center gap-2 px-3 py-1.5 text-xs bg-app-bg/40 cursor-pointer hover:bg-app-surface-hover/60 font-medium">
                      <input type="checkbox" checked={allSelected(g.rows)} onChange={() => toggleRows(g.rows)} />
                      <span className="text-app-text truncate">{g.summary}</span>
                      <span className="ml-auto text-app-text-muted">
                        {m.tunes_laps_count({ count: g.rows.length })}
                      </span>
                    </label>
                    <div className="divide-y divide-app-border">{g.rows.map(renderLapRow)}</div>
                  </div>
                );
              })
            : visibleRows.map(renderLapRow)}
        </div>

        {error && <div className="text-xs text-status-danger">{error}</div>}

        <DialogFooter className="border-0 bg-transparent p-0 -mx-0 -mb-0">
          <Button variant="app-outline" size="app-sm" onClick={onClose}>
            {m.review_cancel()}
          </Button>
          <Button variant="app-primary" size="app-sm" onClick={submit} disabled={importLaps.isPending || selectedIds.length === 0} title={selectedIds.length === 0 ? m.tunes_select_at_least_one_lap() : undefined}>
            {importLaps.isPending ? m.tunes_importing_laps() : m.tunes_import_laps_button({ count: selectedIds.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
