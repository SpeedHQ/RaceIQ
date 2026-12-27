import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { m } from "@raceiq/client-platform/messages";
import { Badge } from "@raceiq/client-ui/badge";
import { Button } from "@raceiq/client-ui/button";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@raceiq/client-ui/table";
import { useLmuSetupFiles, type LmuSetupFile } from "../queries/lmu-setups";
import { LmuSetupCompareDialog } from "./LmuSetupCompareDialog";
import { LmuSetupImportDialog } from "./LmuSetupImportDialog";
import { ROOT_FOLDER } from "./lmu-setup-folders";

const PAGE_SIZE = 10;

const filterOptions = (values: readonly (string | null)[]) => [
  { value: "", label: m.lmu_setup_ws_all() },
  ...[...new Set(values.flatMap((value) => (value ? [value] : [])))].map((value) => ({ value, label: value })),
];

const trackFilterOptions = (files: readonly LmuSetupFile[]) => [
  { value: "", label: m.lmu_setup_ws_all() },
  ...[...new Set(files.map((file) => file.trackFolder))].map((value) => ({ value: value || ROOT_FOLDER, label: value || m.lmu_setup_ws_root_folder() })),
];

interface SetupFilters { car: string; className: string; track: string }

function matchesFilters(file: LmuSetupFile, filters: SetupFilters): boolean {
  const trackFolder = filters.track === ROOT_FOLDER ? "" : filters.track;
  return (!filters.car || file.carName === filters.car)
    && (!filters.className || file.className === filters.className)
    && (!filters.track || file.trackFolder === trackFolder);
}

function useFilteredPage(files: readonly LmuSetupFile[]) {
  const [filters, setFilters] = useState<SetupFilters>({ car: "", className: "", track: "" });
  const [requestedPage, setPage] = useState(0);
  const filteredFiles = files.filter((file) => matchesFilters(file, filters));
  const totalPages = Math.max(1, Math.ceil(filteredFiles.length / PAGE_SIZE));
  const page = Math.min(requestedPage, totalPages - 1);
  const pageFiles = filteredFiles.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const setFilter = (name: keyof SetupFilters, value: string) => {
    setFilters((previous) => ({ ...previous, [name]: value }));
    setPage(0);
  };
  return { filters, setFilter, filteredFiles, pageFiles, page, totalPages, setPage };
}

function withSelection(selected: ReadonlySet<string>, paths: readonly string[], checked: boolean): ReadonlySet<string> {
  const next = new Set(selected);
  for (const path of paths) {
    if (checked) next.add(path);
    else next.delete(path);
  }
  return next;
}

/** The two selected readable setups, or null when the selection is not a pair. */
function comparedPaths(files: readonly LmuSetupFile[], selected: ReadonlySet<string>): readonly [string, string] | null {
  const [a, b, ...rest] = files.filter((file) => !file.error && selected.has(file.path)).map((file) => file.path);
  return a && b && rest.length === 0 ? [a, b] : null;
}

function EmptyListingHint({ rootExists, fileCount }: { rootExists: boolean; fileCount: number }) {
  if (rootExists && fileCount > 0) return null;
  return (
    <p role="status">
      {rootExists ? m.lmu_setup_ws_empty_root() : m.lmu_setup_ws_missing_root()} {m.lmu_setup_ws_upload_hint()}
    </p>
  );
}

function ListingStatus({ listing }: { listing: ReturnType<typeof useLmuSetupFiles> }) {
  const rootExists = Boolean(listing.data?.baseDir);
  return (
    <>
      {listing.isLoading && <p role="status">{m.common_loading()}</p>}
      {listing.data && <EmptyListingHint rootExists={rootExists} fileCount={listing.data.files.length} />}
      {listing.isError && <p role="alert">{listing.error.message}</p>}
      {listing.data?.error && rootExists && <p role="alert">{listing.data.error}</p>}
    </>
  );
}

function SetupFileRow({ file, rank, selected, onSelect, onOpen }: { file: LmuSetupFile; rank: number; selected: boolean; onSelect: (checked: boolean) => void; onOpen: () => void }) {
  return (
    <TableRow className="transition-colors hover:bg-app-surface-hover/50">
      <TableCell className="text-center">
        <input
          type="checkbox"
          className="size-4 accent-app-accent"
          aria-label={file.fileName}
          checked={selected}
          disabled={Boolean(file.error)}
          onChange={(event) => onSelect(event.currentTarget.checked)}
        />
      </TableCell>
      <TableCell className="px-3 py-2 text-center font-mono text-app-text-muted tabular-nums">
        <span className="text-sm font-bold">{rank}</span>
      </TableCell>
      <TableCell className="px-3 py-2 text-app-text">
        <button type="button" className="block w-full min-w-0 text-left" disabled={Boolean(file.error)} onClick={onOpen}>
          <span className="block truncate text-app-body font-semibold">{file.fileName}</span>
          <span className="mt-1 block truncate text-app-caption text-app-text-muted">{file.trackName || m.lmu_setup_ws_root_folder()}</span>
        </button>
        {file.error && (
          <p role="alert" className="mt-1 text-app-caption text-app-text-muted">
            {file.error}
          </p>
        )}
      </TableCell>
      <TableCell className="hidden @3xl/workspace:table-cell truncate px-3 py-2 text-app-text-secondary">{file.carName ?? "—"}</TableCell>
      <TableCell className="hidden @3xl/workspace:table-cell truncate px-3 py-2 text-app-text-secondary">{file.trackName || m.lmu_setup_ws_root_folder()}</TableCell>
      <TableCell className="hidden @3xl/workspace:table-cell px-3 py-2 text-app-text-secondary">{file.className && <Badge variant="neutral">{file.className}</Badge>}</TableCell>
    </TableRow>
  );
}

function SetupPager({ page, totalPages, total, onPageChange }: { page: number; totalPages: number; total: number; onPageChange: (page: number) => void }) {
  return (
    <div className="mt-3.5 flex items-center justify-center gap-3.5">
      <Button type="button" onClick={() => onPageChange(page - 1)} disabled={page === 0}>
        {m.setup_prev_button()}
      </Button>
      <span>
        {m.lmu_setup_ws_page_range({ first: page * PAGE_SIZE + 1, last: Math.min(total, (page + 1) * PAGE_SIZE), total, page: page + 1, pages: totalPages })}
      </span>
      <Button type="button" onClick={() => onPageChange(page + 1)} disabled={page >= totalPages - 1}>
        {m.setup_next_button()}
      </Button>
    </div>
  );
}

export function LmuSetupWorkspace() {
  const navigate = useNavigate();
  const listing = useLmuSetupFiles();
  const [importOpen, setImportOpen] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [compareOpen, setCompareOpen] = useState(false);
  const files = listing.data?.files ?? [];
  const rootExists = Boolean(listing.data?.baseDir);
  const { filters, setFilter, filteredFiles, pageFiles, page, totalPages, setPage } = useFilteredPage(files);
  const selectablePaths = pageFiles.filter((file) => !file.error).map((file) => file.path);
  const carOptions = filterOptions(files.map((file) => file.carName));
  const classOptions = filterOptions(files.map((file) => file.className));
  const trackOptions = trackFilterOptions(files);
  const compared = comparedPaths(files, selected);

  const openSetup = (path: string) => void navigate({ to: "/lmu/setups/edit", search: { path } });
  const select = (paths: readonly string[], checked: boolean) => setSelected((previous) => withSelection(previous, paths, checked));

  return (
    <main className="min-w-0 p-4">
      <div className="flex flex-wrap items-center gap-2 pb-4">
        <Button type="button" onClick={() => void listing.refetch()} disabled={listing.isFetching}>
          {listing.isFetching ? m.setup_refreshing() : m.setup_refresh_button()}
        </Button>
        <Button
          type="button"
          variant="app-outline"
          size="app-md"
          onClick={() => setImportOpen(true)}
        >
          {m.setup_import_button()}
        </Button>
        <Button type="button" variant="app-outline" onClick={() => void navigate({ to: "/lmu/setups/guides" })}>
          {m.lmu_guide_title()}
        </Button>
        {compared && (
          <Button type="button" variant="app-outline" size="app-md" onClick={() => setCompareOpen(true)}>
            {m.lmu_setup_ws_compare()}
          </Button>
        )}
        <section className="ml-auto flex w-full flex-wrap items-center gap-2 @3xl/workspace:w-auto" aria-label={m.lmu_setup_ws_filters()}>
          <SearchSelect
            className="w-full @3xl/workspace:w-48"
            value={filters.track}
            onChange={(value) => setFilter("track", value)}
            options={trackOptions}
            ariaLabel={m.lmu_setup_ws_filter_track()}
            placeholder={m.setup_any_track()}
          />
          <SearchSelect
            className="w-full @3xl/workspace:w-48"
            value={filters.car}
            onChange={(value) => setFilter("car", value)}
            options={carOptions}
            ariaLabel={m.lmu_setup_ws_filter_car()}
            placeholder={m.setup_any_car()}
          />
          <SearchSelect
            className="w-full @3xl/workspace:w-48"
            value={filters.className}
            onChange={(value) => setFilter("className", value)}
            options={classOptions}
            ariaLabel={m.lmu_setup_ws_filter_class()}
            placeholder={m.lmu_setup_ws_filter_class()}
          />
        </section>
      </div>
      <ListingStatus listing={listing} />
      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead className="w-11 text-center">
              <input
                type="checkbox"
                className="size-4 accent-app-accent"
                aria-label={m.tunes_select_all()}
                checked={selectablePaths.length > 0 && selectablePaths.every((path) => selected.has(path))}
                disabled={selectablePaths.length === 0}
                onChange={(event) => select(selectablePaths, event.currentTarget.checked)}
              />
            </TableHead>
            <TableHead>{m.setup_table_rank()}</TableHead>
            <TableHead>{m.setup_table_tune()}</TableHead>
            <TableHead className="hidden @3xl/workspace:table-cell">{m.label_car()}</TableHead>
            <TableHead className="hidden @3xl/workspace:table-cell">{m.label_track()}</TableHead>
            <TableHead className="hidden @3xl/workspace:table-cell">{m.label_category()}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {pageFiles.map((file, index) => (
            <SetupFileRow
              key={file.path}
              file={file}
              rank={page * PAGE_SIZE + index + 1}
              selected={selected.has(file.path)}
              onSelect={(checked) => select([file.path], checked)}
              onOpen={() => openSetup(file.path)}
            />
          ))}
          {filteredFiles.length === 0 && (
            <TableRow>
              <TableCell className="text-center" colSpan={6}>
                <div className="py-10 text-app-text-muted">{m.setup_no_matches()}</div>
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      {filteredFiles.length > 0 && <SetupPager page={page} totalPages={totalPages} total={filteredFiles.length} onPageChange={setPage} />}
      {compareOpen && compared && (
        <LmuSetupCompareDialog paths={compared} onClose={() => setCompareOpen(false)} onExplain={(parameter) => void navigate({ to: "/lmu/setups/guides", search: { parameter } })} />
      )}
      {importOpen && (
        <LmuSetupImportDialog tracks={listing.data?.tracks ?? []} folderExists={rootExists} initialFolder={filters.track} onClose={() => setImportOpen(false)} onImported={openSetup} />
      )}
    </main>
  );
}
