import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { m } from "@raceiq/client-platform/messages";
import { Badge } from "@raceiq/client-ui/badge";
import { Button } from "@raceiq/client-ui/button";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@raceiq/client-ui/table";
import { useLmuSetupFiles } from "../queries/lmu-setups";
import { LmuSetupCompareDialog } from "./LmuSetupCompareDialog";
import { LmuSetupImportDialog } from "./LmuSetupImportDialog";
import { ROOT_FOLDER } from "./lmu-setup-folders";

const PAGE_SIZE = 10;

const filterOptions = (values: readonly (string | null)[]) => [
  { value: "", label: m.lmu_setup_ws_all() },
  ...[...new Set(values.flatMap((value) => (value ? [value] : [])))].map((value) => ({ value, label: value })),
];

export function LmuSetupWorkspace() {
  const navigate = useNavigate();
  const listing = useLmuSetupFiles();
  const [importOpen, setImportOpen] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [compareOpen, setCompareOpen] = useState(false);
  const [filterCar, setFilterCar] = useState("");
  const [filterClass, setFilterClass] = useState("");
  const [filterTrack, setFilterTrack] = useState("");
  const [page, setPage] = useState(0);
  const files = listing.data?.files ?? [];
  const rootExists = Boolean(listing.data?.baseDir);
  const filteredFiles = files.filter(
    (file) => (!filterCar || file.carName === filterCar) && (!filterClass || file.className === filterClass) && (!filterTrack || file.trackFolder === (filterTrack === ROOT_FOLDER ? "" : filterTrack)),
  );
  const totalPages = Math.max(1, Math.ceil(filteredFiles.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageFiles = filteredFiles.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);
  const selectablePaths = pageFiles.filter((file) => !file.error).map((file) => file.path);
  const carOptions = filterOptions(files.map((file) => file.carName));
  const classOptions = filterOptions(files.map((file) => file.className));
  const trackOptions = [
    { value: "", label: m.lmu_setup_ws_all() },
    ...[...new Set(files.map((file) => file.trackFolder))].map((value) => ({ value: value || ROOT_FOLDER, label: value || m.lmu_setup_ws_root_folder() })),
  ];
  const [compareA, compareB, ...rest] = files.filter((file) => !file.error && selected.has(file.path)).map((file) => file.path);
  const compared = compareA && compareB && rest.length === 0 ? ([compareA, compareB] as const) : null;

  const openSetup = (path: string) => void navigate({ to: "/lmu/setups/edit", search: { path } });
  const select = (paths: readonly string[], checked: boolean) => setSelected((previous) => {
    const next = new Set(previous);
    for (const path of paths) {
      if (checked) next.add(path);
      else next.delete(path);
    }
    return next;
  });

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
            value={filterTrack}
            onChange={(v) => {
              setFilterTrack(v);
              setPage(0);
            }}
            options={trackOptions}
            ariaLabel={m.lmu_setup_ws_filter_track()}
            placeholder={m.setup_any_track()}
          />
          <SearchSelect
            className="w-full @3xl/workspace:w-48"
            value={filterCar}
            onChange={(v) => {
              setFilterCar(v);
              setPage(0);
            }}
            options={carOptions}
            ariaLabel={m.lmu_setup_ws_filter_car()}
            placeholder={m.setup_any_car()}
          />
          <SearchSelect
            className="w-full @3xl/workspace:w-48"
            value={filterClass}
            onChange={(v) => {
              setFilterClass(v);
              setPage(0);
            }}
            options={classOptions}
            ariaLabel={m.lmu_setup_ws_filter_class()}
            placeholder={m.lmu_setup_ws_filter_class()}
          />
        </section>
      </div>
      {listing.isLoading && <p role="status">{m.common_loading()}</p>}
      {listing.data && (!rootExists || files.length === 0) && (
        <p role="status">
          {rootExists ? m.lmu_setup_ws_empty_root() : m.lmu_setup_ws_missing_root()} {m.lmu_setup_ws_upload_hint()}
        </p>
      )}
      {listing.isError && <p role="alert">{listing.error.message}</p>}
      {listing.data?.error && rootExists && <p role="alert">{listing.data.error}</p>}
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
            <TableRow key={file.path} className="transition-colors hover:bg-app-surface-hover/50">
              <TableCell className="text-center">
                <input
                  type="checkbox"
                  className="size-4 accent-app-accent"
                  aria-label={file.fileName}
                  checked={selected.has(file.path)}
                  disabled={Boolean(file.error)}
                  onChange={(event) => select([file.path], event.currentTarget.checked)}
                />
              </TableCell>
              <TableCell className="px-3 py-2 text-center font-mono text-app-text-muted tabular-nums">
                <span className="text-sm font-bold">{safePage * PAGE_SIZE + index + 1}</span>
              </TableCell>
              <TableCell className="px-3 py-2 text-app-text">
                <button type="button" className="block w-full min-w-0 text-left" disabled={Boolean(file.error)} onClick={() => openSetup(file.path)}>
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
      {filteredFiles.length > 0 && (
        <div className="mt-3.5 flex items-center justify-center gap-3.5">
          <Button type="button" onClick={() => setPage(safePage - 1)} disabled={safePage === 0}>
            {m.setup_prev_button()}
          </Button>
          <span>
            {safePage * PAGE_SIZE + 1}–{Math.min(filteredFiles.length, (safePage + 1) * PAGE_SIZE)} of {filteredFiles.length} · page {safePage + 1}/{totalPages}
          </span>
          <Button type="button" onClick={() => setPage(safePage + 1)} disabled={safePage >= totalPages - 1}>
            {m.setup_next_button()}
          </Button>
        </div>
      )}
      {compareOpen && compared && (
        <LmuSetupCompareDialog paths={compared} onClose={() => setCompareOpen(false)} onExplain={(parameter) => void navigate({ to: "/lmu/setups/guides", search: { parameter } })} />
      )}
      {importOpen && (
        <LmuSetupImportDialog tracks={listing.data?.tracks ?? []} folderExists={rootExists} initialFolder={filterTrack} onClose={() => setImportOpen(false)} onImported={openSetup} />
      )}
    </main>
  );
}
