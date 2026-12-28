import { type ReactNode, useMemo, useRef, useState } from "react";
import { TuneBrowserRow } from "./TuneBrowserRow";
import type { SourceTab, TuneRow } from "./types";
import { m } from "@raceiq/client-platform/messages";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { Button } from "@raceiq/client-ui/button";
import { SortableTableHead } from "@raceiq/client-ui/sortable-table-head";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@raceiq/client-ui/table";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";

export interface SetupBrowserProps {
  rows: TuneRow[];
  carNames: Record<string, string>;
  trackNames: Record<string, string>;
  trackOptions: Array<{ value: string; label: string }>;
  carOptions: Array<{ value: string; label: string }>;
  sources: SourceTab[];
  renderSettings: (row: TuneRow) => ReactNode;
  onClone?: (row: TuneRow) => void;
  onEdit?: (row: TuneRow) => void;
  onDelete?: (row: TuneRow) => Promise<void>;
  onDuplicate?: (row: TuneRow) => void;
  isDuplicating?: boolean;
  onNewTune?: () => void;
  /** Read-only browse mode: hides create/import and per-row owner actions
   *  (used for game sources that surface community setups you can't edit). */
  readOnly?: boolean;
  onImportFile?: (file: File) => void;
  importing?: boolean;
  onRefresh?: () => void;
  refreshing?: boolean;
  /** Extra header action rendered next to "+ New tune" — e.g. a link to a
   *  dedicated import-from-file page instead of the built-in file picker. */
  headerExtra?: ReactNode;
  /** Adds Status and Action columns, e.g. whether the game can use each setup. */
  renderStatus?: (row: TuneRow) => ReactNode;
  renderAction?: (row: TuneRow) => ReactNode;
}

const PAGE_SIZE = 10;


interface RowFilters {
  track: string;
  car: string;
  source: SourceTab["key"];
  author: string;
}

function matchesFilters(row: TuneRow, { track, car, source, author }: RowFilters): boolean {
  if (track && row.trackId !== track) return false;
  if (car && row.carId !== car) return false;
  if (source !== "all" && row.source !== source) return false;
  return !author || row.author.toLowerCase().includes(author);
}

function compareLapTimes(a: TuneRow, b: TuneRow, ascending: boolean): number {
  const ta = a.lapTimeSec ?? Number.POSITIVE_INFINITY;
  const tb = b.lapTimeSec ?? Number.POSITIVE_INFINITY;
  if (ta === tb) return 0;
  return ascending ? ta - tb : tb - ta;
}

function ImportControl({ onImportFile, importing }: { onImportFile: (file: File) => void; importing?: boolean }) {
  const importInputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={importInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onImportFile(file);
          e.target.value = "";
        }}
      />
      <Button
        type="button"
        className="text-app-compact font-semibold uppercase tracking-wide border border-app-border text-app-text-secondary hover:text-app-text px-3.5 py-2 rounded disabled:opacity-50"
        onClick={() => importInputRef.current?.click()}
        disabled={importing}
      >
        {importing ? m.setup_importing() : m.setup_import_button()}
      </Button>
    </>
  );
}

function Pager({ page, totalPages, total, onPage }: { page: number; totalPages: number; total: number; onPage: (update: (page: number) => number) => void }) {
  return (
    <div className="flex items-center justify-center gap-3.5 mt-3.5">
      <Button
        type="button"
        className="font-mono text-app-compact uppercase tracking-wide bg-app-surface border border-app-border rounded-md px-3.5 py-2 hover:border-app-accent hover:text-app-accent disabled:opacity-40 disabled:cursor-not-allowed"
        onClick={() => onPage((p) => Math.max(0, p - 1))}
        disabled={page === 0}
      >
        {m.setup_prev_button()}
      </Button>
      <span className="font-mono text-app-compact text-app-text-muted tabular-nums">
        {page * PAGE_SIZE + 1}–{Math.min(total, (page + 1) * PAGE_SIZE)} of {total} · page {page + 1}/{totalPages}
      </span>
      <Button
        type="button"
        className="font-mono text-app-compact uppercase tracking-wide bg-app-surface border border-app-border rounded-md px-3.5 py-2 hover:border-app-accent hover:text-app-accent disabled:opacity-40 disabled:cursor-not-allowed"
        onClick={() => onPage((p) => Math.min(totalPages - 1, p + 1))}
        disabled={page >= totalPages - 1}
      >
        {m.setup_next_button()}
      </Button>
    </div>
  );
}

export function SetupBrowser(props: SetupBrowserProps) {
  const { rows, trackOptions, carOptions, sources } = props;
  const [track, setTrack] = useState("");
  const [car, setCar] = useState("");
  const [source, setSource] = useState<SourceTab["key"]>("all");
  const [author, setAuthor] = useState("");
  const [sortAsc, setSortAsc] = useState(true);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [page, setPage] = useState(0);

  const visible = useMemo(() => {
    const filters = { track, car, source, author: author.trim().toLowerCase() };
    const filtered = rows.filter((row) => matchesFilters(row, filters));
    if (track) filtered.sort((a, b) => compareLapTimes(a, b, sortAsc));
    return filtered;
  }, [rows, track, car, source, author, sortAsc]);

  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageRows = visible.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);
  const resetView = () => {
    setPage(0);
    setOpenKey(null);
  };
  const pickTrack = (v: string) => {
    setTrack(v === "any" ? "" : v);
    resetView();
  };
  const pickCar = (v: string) => {
    setCar(v === "any" ? "" : v);
    resetView();
  };
  const pickSource = (v: SourceTab["key"]) => {
    setSource(v);
    resetView();
  };
  const pickAuthor = (v: string) => {
    setAuthor(v);
    resetView();
  };

  const columnCount = (track ? 8 : 7) + (props.renderStatus ? 1 : 0) + (props.renderAction ? 1 : 0);

  return (
    <div className="min-w-0 p-4">
      <div className="flex flex-wrap items-center gap-2 pb-4">
        <div className="min-w-0 max-w-full overflow-x-auto">
          <ToggleGroup03
            ariaLabel="Setup sources"
            value={source}
            onValueChange={(value) => {
              if (sources.some((item) => item.key === value)) pickSource(value as SourceTab["key"]);
            }}
            options={sources.map((item) => ({ value: item.key, label: item.label }))}
          />
        </div>
        <AppInput
          type="search"
          value={author}
          onChange={(event) => pickAuthor(event.target.value)}
          placeholder={m.setup_search_author()}
          className="h-8 w-40"
        />
        {props.onRefresh && (
          <Button
            type="button"
            className="text-app-caption uppercase tracking-wide text-app-text-muted hover:text-app-text-secondary disabled:opacity-50 rounded"
            onClick={props.onRefresh}
            disabled={props.refreshing}
          >
            {props.refreshing ? m.setup_refreshing() : m.setup_refresh_button()}
          </Button>
        )}
        {props.headerExtra}
        {props.onImportFile && <ImportControl onImportFile={(file) => props.onImportFile?.(file)} importing={props.importing} />}
        {props.onNewTune && (
          <Button type="button" variant="app-primary" size="app-md" onClick={props.onNewTune}>
            {m.setup_new_tune()}
          </Button>
        )}
        <div className="ml-auto flex w-full flex-wrap items-center gap-2 @3xl/workspace:w-auto">
          <SearchSelect className="w-full @3xl/workspace:w-48" value={track} options={trackOptions} onChange={pickTrack} placeholder={m.setup_any_track()} />
          <SearchSelect className="w-full @3xl/workspace:w-48" value={car} options={carOptions} onChange={pickCar} placeholder={m.setup_any_car()} />
        </div>
      </div>

      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead>{m.setup_table_rank()}</TableHead>
            <TableHead>{m.setup_table_tune()}</TableHead>
            <TableHead className="hidden @3xl/workspace:table-cell">{m.label_car()}</TableHead>
            <TableHead className="hidden @3xl/workspace:table-cell">{m.label_track()}</TableHead>
            <TableHead className="hidden @3xl/workspace:table-cell">{m.label_category()}</TableHead>
            <TableHead className="hidden @3xl/workspace:table-cell">{m.label_author()}</TableHead>
            {track && (
              <SortableTableHead className="text-right" direction={sortAsc ? "ascending" : "descending"} onSort={() => setSortAsc((ascending) => !ascending)}>
                {m.label_lap()}
              </SortableTableHead>
            )}
            {props.renderStatus && <TableHead>{m.setup_status()}</TableHead>}
            {props.renderAction && <TableHead>{m.setup_action()}</TableHead>}
            <TableHead className="hidden @3xl/workspace:table-cell sr-only">{m.label_actions()}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {pageRows.map((row, index) => (
            <TuneBrowserRow
              key={row.key}
              row={row}
              rank={safePage * PAGE_SIZE + index + 1}
              showLapTime={Boolean(track)}
              carName={props.carNames[row.carId] ?? `Car #${row.carId}`}
              trackName={row.trackId != null ? (props.trackNames[row.trackId] ?? `Track #${row.trackId}`) : null}
              isOpen={openKey === row.key}
              onToggle={() => setOpenKey(openKey === row.key ? null : row.key)}
              onClone={props.onClone}
              onEdit={props.onEdit}
              onDelete={props.onDelete}
              onDuplicate={props.onDuplicate}
              isDuplicating={props.isDuplicating}
              renderSettings={props.renderSettings}
              readOnly={props.readOnly}
              renderStatus={props.renderStatus}
              renderAction={props.renderAction}
            />
          ))}
          {visible.length === 0 && (
            <TableRow>
              <TableCell className="text-center" colSpan={columnCount}>
                <div className="py-10">{m.setup_no_matches()}</div>
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>

      {visible.length > 0 && <Pager page={safePage} totalPages={totalPages} total={visible.length} onPage={setPage} />}
      {track && <p className="text-app-caption text-app-text-dim mt-2.5">{m.setup_sort_info()}</p>}
    </div>
  );
}
