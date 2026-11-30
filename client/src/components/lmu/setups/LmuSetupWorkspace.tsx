import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { parseSVM } from "@raceiq/game-lmu-metadata/setups/svm";
import { useLmuSetupFiles, useSaveLmuSetup, fetchLmuSetupContent } from "@/hooks/lmu-setup-queries";
import type { LmuSetupContent } from "@/hooks/lmu-setup-queries";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { SessionImportModal } from "@raceiq/sessions-page/ui";
import { SessionsPageHostProvider } from "@/features/sessions-page-host";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SearchSelect } from "@/components/ui/SearchSelect";
import { AppInput } from "@/components/ui/AppInput";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { m } from "@/paraglide/messages";
import { LmuSetupCompare } from "./LmuSetupCompare";
import { useLmuSetupSession, type LoadedLmuSetup as Loaded } from "@/stores/lmu-setups";

type Slot = "a" | "b";
const ROOT_FOLDER = "__settings_root__";
const PAGE_SIZE = 10;
function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}
function encodeBase64(value: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < value.length; offset += 0x8000) binary += String.fromCharCode(...value.subarray(offset, offset + 0x8000));
  return btoa(binary);
}
function contentLoaded(content: LmuSetupContent): Loaded {
  const parsed = parseSVM(decodeBase64(content.contentBase64));
  if (!parsed.ok) throw new Error(parsed.error);
  return { id: content.path, document: parsed.document, source: { kind: "file", path: content.path, sha256: content.sha256 }, fileName: content.fileName };
}
function validFilename(name: string): boolean {
  if (!name || name !== name.trim() || /[<>:"/\\|?*]/.test(name) || [...name].some((c) => c.charCodeAt(0) <= 31 || c.charCodeAt(0) === 127) || /[. ]$/.test(name) || name === "." || name === "..")
    return false;
  const final = /\.[^.]+$/.test(name) ? name : `${name}.svm`;
  return final.length <= 160 && /\.svm$/i.test(final) && !/^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(final);
}

export function LmuSetupWorkspace() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const listing = useLmuSetupFiles();
  const save = useSaveLmuSetup();
  const [importOpen, setImportOpen] = useState(false);
  const [importTrackFolder, setImportTrackFolder] = useState<string | null>(null);
  const [importFilename, setImportFilename] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [compareOpen, setCompareOpen] = useState(false);
  const request = useRef<Record<Slot, number>>({ a: 0, b: 0 });
  const [compareLoading, setCompareLoading] = useState(0);
  const { setCompareA, compareA, setCompareB, compareB, setLoaded } = useLmuSetupSession();
  const [filterCar, setFilterCar] = useState("");
  const [filterClass, setFilterClass] = useState("");
  const [filterTrack, setFilterTrack] = useState("");
  const [page, setPage] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const files = listing.data?.files ?? [];
  const tracks = listing.data?.tracks ?? [];
  const rootExists = Boolean(listing.data?.baseDir);
  const filteredFiles = files.filter(
    (file) => (!filterCar || file.carName === filterCar) && (!filterClass || file.className === filterClass) && (!filterTrack || file.trackFolder === (filterTrack === ROOT_FOLDER ? "" : filterTrack)),
  );
  const totalPages = Math.max(1, Math.ceil(filteredFiles.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageFiles = filteredFiles.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);
  const carOptions = [{ value: "", label: m.lmu_setup_ws_all() }, ...[...new Set(files.flatMap((f) => (f.carName ? [f.carName] : [])))].map((value) => ({ value, label: value }))];
  const classOptions = [{ value: "", label: m.lmu_setup_ws_all() }, ...[...new Set(files.flatMap((f) => (f.className ? [f.className] : [])))].map((value) => ({ value, label: value }))];
  const trackOptions = [
    { value: "", label: m.lmu_setup_ws_all() },
    ...[...new Set(files.map((f) => f.trackFolder))].map((value) => ({ value: value || ROOT_FOLDER, label: value || m.lmu_setup_ws_root_folder() })),
  ];
  const selectableIds = files.filter((file) => !file.error).map((file) => file.path);
  const selectedIds = selectableIds.filter((id) => selected.has(id));

  async function choose(id: string, slot: Slot) {
    const version = ++request.current[slot];
    setCompareLoading((n) => n + 1);
    try {
      const content = await queryClient.fetchQuery({ queryKey: ["lmu-setup-content", id], queryFn: () => fetchLmuSetupContent(id), staleTime: 30_000 });
      if (request.current[slot] !== version) return;
      const next = contentLoaded(content);
      setLoaded((previous) => new Map(previous).set(next.id, next));
      if (slot === "a") setCompareA(next);
      else setCompareB(next);
    } catch (reason) {
      if (request.current[slot] === version) setError(reason instanceof Error ? reason.message : m.lmu_setup_ws_upload_invalid());
    } finally {
      setCompareLoading((n) => Math.max(0, n - 1));
    }
  }
  async function compareSelected() {
    if (selectedIds.length !== 2 || save.isPending) return;
    setCompareA(null);
    setCompareB(null);
    setCompareOpen(true);
    await Promise.all([choose(selectedIds[0]!, "a"), choose(selectedIds[1]!, "b")]);
  }
  async function upload(file: File) {
    if (save.isPending || !rootExists || importTrackFolder === null) return;
    if (!/\.svm$/i.test(file.name) || file.size > 1024 * 1024) throw new Error(m.lmu_setup_ws_upload_invalid());
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parsed = parseSVM(bytes);
    if (!parsed.ok) throw new Error(m.lmu_setup_ws_invalid_svm({ message: parsed.error, line: parsed.line === null ? "—" : String(parsed.line) }));
    const saved = await save.mutateAsync({ source: { kind: "upload", contentBase64: encodeBase64(bytes), trackFolder: importTrackFolder }, fileName: importFilename || file.name, edits: [] });
    const next = contentLoaded(saved);
    setLoaded((previous) => new Map(previous).set(next.id, next));
    void navigate({ to: "/lmu/setups/edit", search: { path: next.source.path } });
  }
  function toggleSelection(id: string) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setCompareOpen(false);
  }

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
          onClick={() => {
            setImportTrackFolder(filterTrack ? (filterTrack === ROOT_FOLDER ? "" : filterTrack) : null);
            setImportFilename("");
            setImportOpen(true);
          }}
          disabled={save.isPending}
        >
          {m.setup_import_button()}
        </Button>
        <Button type="button" variant="app-outline" onClick={() => void navigate({ to: "/lmu/setups/guides" })}>
          {m.lmu_guide_title()}
        </Button>
        {selectedIds.length === 2 && (
          <Button type="button" variant="app-outline" size="app-md" onClick={() => void compareSelected()} disabled={save.isPending || compareLoading > 0}>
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
      {(!rootExists || files.length === 0) && !listing.isLoading && (
        <p role="status">
          {rootExists ? m.lmu_setup_ws_empty_root() : m.lmu_setup_ws_missing_root()} {m.lmu_setup_ws_upload_hint()}
        </p>
      )}
      {listing.isError && <p role="alert">{m.lmu_setup_ws_error({ message: listing.error.message })}</p>}
      {listing.data?.error && rootExists && <p role="alert">{m.lmu_setup_ws_error({ message: listing.data.error })}</p>}
      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead className="w-11 text-center">
              <input
                type="checkbox"
                className="size-4 accent-app-accent"
                aria-label={m.tunes_select_all()}
                checked={pageFiles.some((f) => !f.error) && pageFiles.filter((f) => !f.error).every((f) => selected.has(f.path))}
                disabled={!pageFiles.some((f) => !f.error)}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setSelected((prev) => {
                    const next = new Set(prev);
                    for (const f of pageFiles)
                      if (!f.error) {
                        if (checked) next.add(f.path);
                        else next.delete(f.path);
                      }
                    return next;
                  });
                }}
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
                  onChange={() => toggleSelection(file.path)}
                />
              </TableCell>
              <TableCell className="px-3 py-2 text-center font-mono text-app-text-muted tabular-nums">
                <span className="text-sm font-bold">{safePage * PAGE_SIZE + index + 1}</span>
              </TableCell>
              <TableCell className="px-3 py-2 text-app-text">
                <button type="button" className="block w-full min-w-0 text-left" disabled={Boolean(file.error)} onClick={() => void navigate({ to: "/lmu/setups/edit", search: { path: file.path } })}>
                  <span className="block truncate text-app-body font-semibold">{file.fileName}</span>
                  <span className="mt-1 block truncate text-app-caption text-app-text-muted">{file.trackName || m.lmu_setup_ws_root_folder()}</span>
                </button>
                {file.error && (
                  <p role="alert" className="mt-1 text-app-caption text-app-text-muted">
                    {m.lmu_setup_ws_error({ message: file.error })}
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
      {error && <p role="alert">{m.lmu_setup_ws_error({ message: error })}</p>}
      <Dialog open={compareOpen && selectedIds.length === 2} onOpenChange={setCompareOpen}>
        <DialogContent size="lg" layout="scrollable">
          <DialogHeader>
            <DialogTitle>{m.lmu_setup_ws_compare()}</DialogTitle>
            <DialogDescription>{m.lmu_setup_ws_compare_originals()}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap gap-3">
            <strong>{compareA?.fileName}</strong>
            <strong>{compareB?.fileName}</strong>
          </div>
          {compareLoading > 0 ? (
            <p role="status">{m.common_loading()}</p>
          ) : (
            <LmuSetupCompare
              a={compareA?.document ?? null}
              b={compareB?.document ?? null}
              onExplain={(parameter) => {
                setCompareOpen(false);
                void navigate({ to: "/lmu/setups/guides", search: { parameter } });
              }}
            />
          )}
        </DialogContent>
      </Dialog>
      {importOpen && (
        <SessionsPageHostProvider>
        <SessionImportModal
          gameId="lmu"
          onClose={() => setImportOpen(false)}
          setupImport={{
            accept: ".svm",
            hint: m.lmu_setup_ws_upload_hint(),
            onInspect: async (file) => {
              setImportTrackFolder(null);
              setImportFilename(file.name);
              if (!/\.svm$/i.test(file.name) || file.size > 1024 * 1024) throw new Error(m.lmu_setup_ws_upload_invalid());
              const parsed = parseSVM(new Uint8Array(await file.arrayBuffer()));
              if (!parsed.ok) throw new Error(m.lmu_setup_ws_invalid_svm({ message: parsed.error, line: parsed.line === null ? "—" : String(parsed.line) }));
              return (
                <div className="text-app-text space-y-1">
                  <p className="font-semibold">{parsed.document.carName}</p>
                  <p className="text-app-text-muted">Le Mans Ultimate · {parsed.document.className}</p>
                </div>
              );
            },
            onImport: upload,
            disabled: !rootExists || importTrackFolder === null || (importFilename !== "" && !validFilename(importFilename)) || save.isPending,
            fields: (
              <>
                <SearchSelect
                  value={importTrackFolder === null ? "" : importTrackFolder || ROOT_FOLDER}
                  onChange={(value) => setImportTrackFolder(value === ROOT_FOLDER ? "" : value || null)}
                  options={[{ value: ROOT_FOLDER, label: m.lmu_setup_ws_root_folder() }, ...tracks.map((t) => ({ value: t.folder, label: t.trackName }))]}
                  ariaLabel={m.lmu_setup_ws_track_folder()}
                  placeholder={m.lmu_setup_ws_track_folder()}
                  disabled={!rootExists || save.isPending}
                />
                <div className="space-y-1">
                  <label className="block" htmlFor="lmu-import-filename">
                    {m.lmu_setup_ws_filename()}
                  </label>
                  <AppInput
                    id="lmu-import-filename"
                    value={importFilename}
                    onChange={(event) => setImportFilename(event.target.value)}
                    placeholder={m.lmu_setup_ws_import_filename_hint()}
                    disabled={save.isPending}
                  />
                  {importFilename !== "" && !validFilename(importFilename) && <p role="alert">{m.lmu_setup_ws_invalid_filename()}</p>}
                </div>
                {!rootExists && <p role="alert">{m.lmu_setup_ws_missing_root()}</p>}
              </>
            ),
          }}
        />
        </SessionsPageHostProvider>
      )}
    </main>
  );
}
