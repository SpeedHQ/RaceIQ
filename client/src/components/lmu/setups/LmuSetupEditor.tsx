import { useBlocker } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { getSvmCapabilities, getSvmFieldAccess } from "@raceiq/game-lmu-metadata/setups/capabilities";
import { parseSVM, writeSVM } from "@raceiq/game-lmu-metadata/setups/svm";
import type { SvmEdit } from "@raceiq/game-lmu-metadata/setups/svm";
import { useLmuSetupFiles, useSaveLmuSetup, fetchLmuSetupContent } from "@/hooks/lmu-setup-queries";
import type { LmuSetupContent } from "@/hooks/lmu-setup-queries";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { AppInput } from "@/components/ui/AppInput";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { m } from "@/paraglide/messages";
import { LmuSetupPages } from "./LmuSetupPages";
import { useLmuSetupSession, type LoadedLmuSetup as Loaded } from "@/stores/lmu-setups";

function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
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

export function LmuSetupEditor({ path }: { path: string | undefined }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const listing = useLmuSetupFiles();
  const save = useSaveLmuSetup();
  const { setActive, setPending, pending, setLoaded } = useLmuSetupSession();
  const [current, setCurrent] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(Boolean(path));
  const [error, setError] = useState<string | null>(null);
  const [filename, setFilename] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const request = useRef(0);
  const dirty = pending.size > 0;
  const nameValid = validFilename(filename);
  const rootExists = Boolean(listing.data?.baseDir);
  const sourceValid = Boolean(current && listing.data?.files.some((file) => file.path === current.source.path && !file.error));
  const selection = useRef({ dirty });
  useBlocker({
    shouldBlockFn: () => selection.current.dirty && !window.confirm(m.lmu_setup_ws_discard_title()),
    enableBeforeUnload: false,
  });
  selection.current = { dirty };

  useEffect(() => {
    const id = ++request.current;
    setCurrent(null);
    setActive(null);
    setPending(new Map());
    setError(null);
    if (!path) {
      setLoading(false);
      setError("Missing setup path");
      return;
    }
    setLoading(true);
    queryClient
      .fetchQuery({ queryKey: ["lmu-setup-content", path], queryFn: () => fetchLmuSetupContent(path), staleTime: 30_000 })
      .then((content) => {
        if (request.current !== id) return;
        const next = contentLoaded(content);
        setLoaded((previous) => new Map(previous).set(next.id, next));
        setCurrent(next);
        setActive(next);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (request.current !== id) return;
        setError(reason instanceof Error ? reason.message : m.lmu_setup_ws_upload_invalid());
        setLoading(false);
      });
    return () => {
      request.current++;
    };
  }, [path, queryClient, setActive, setLoaded, setPending]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!selection.current.dirty) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, []);
  function back() {
    void navigate({ to: "/lmu/setups" });
  }
  function changeDelta(ids: readonly string[], direction: 1 | -1) {
    if (!current || save.isPending) return;
    const changes: SvmEdit[] = [];
    for (const id of new Set(ids)) {
      const setting = current.document.settings.get(id);
      if (!setting || !getSvmFieldAccess(current.document, id).editable) {
        setError(m.lmu_setup_ws_locked());
        return;
      }
      const delta = (pending.get(id) ?? 0) + direction;
      if (!Number.isSafeInteger(delta) || !Number.isSafeInteger(setting.index + delta) || setting.index + delta < 0) {
        setError(m.lmu_setup_ws_invalid_click());
        return;
      }
      changes.push({ id, delta });
    }
    const next = new Map(pending);
    for (const { id, delta } of changes) {
      if (delta === 0) next.delete(id);
      else next.set(id, delta);
    }
    setPending(next);
    setError(null);
  }
  function download() {
    if (!current || !acknowledged || !nameValid || !dirty || save.isPending) return;
    try {
      const bytes = writeSVM(
        current.document,
        [...pending].map(([id, delta]) => ({ id, delta })),
      );
      const url = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: "application/octet-stream" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = /\.svm$/i.test(filename) ? filename : `${filename}.svm`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      setDialogOpen(false);
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : m.lmu_setup_ws_download_failed());
    }
  }
  async function saveGame() {
    if (!current || !acknowledged || !nameValid || !sourceValid || !rootExists || !dirty || save.isPending) return;
    try {
      const saved = await save.mutateAsync({ source: current.source, fileName: filename, edits: [...pending].map(([id, delta]) => ({ id, delta })) });
      const next = contentLoaded(saved);
      setLoaded((previous) => new Map(previous).set(next.id, next));
      setCurrent(next);
      setActive(next);
      setPending(new Map());
      selection.current.dirty = false;
      setSavedPath(saved.path);
      setDialogOpen(false);
      await navigate({ to: "/lmu/setups/edit", search: { path: saved.path }, replace: true });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : m.lmu_setup_ws_save_failed());
    }
  }
  function openSaveDialog() {
    if (!current) return;
    setFilename(`${current.fileName.replace(/\.svm$/i, "")}-raceiq.svm`);
    setAcknowledged(false);
    setError(null);
    setDialogOpen(true);
  }
  const capabilities = current ? getSvmCapabilities(current.document) : null;
  const preview = current ? [...pending].map(([id, delta]) => ({ id, before: current.document.settings.get(id)!.index, after: current.document.settings.get(id)!.index + delta, delta })) : [];
  return (
    <main className="min-w-0 p-4">
      <Button type="button" variant="app-outline" onClick={back}>
        {m.tab_setups()}
      </Button>
      {loading && <p role="status">{m.common_loading()}</p>}
      {error && <p role="alert">{m.lmu_setup_ws_error({ message: error })}</p>}
      {!loading && current && (
        <>
          <section className="mt-4 flex flex-wrap items-center gap-2 border-t border-app-border pt-4" aria-label={m.lmu_setup_ws_active_setup()}>
            <strong>{current.fileName}</strong>
            <Badge>{current.document.carName}</Badge>
            <Badge variant="neutral">{current.document.className ?? m.lmu_setup_ws_unknown()}</Badge>
            <Badge variant="info">{capabilities?.architecture ?? m.lmu_setup_ws_unknown()}</Badge>
            {current.document.identityWarning && <p role="alert">{m.lmu_setup_ws_error({ message: current.document.identityWarning })}</p>}
          </section>
          <p className="my-3 text-app-caption text-app-text-muted" role="status">
            {m.lmu_setup_ws_warning()}
          </p>
          {preview.length > 0 && (
            <section aria-label={m.lmu_setup_ws_preview()}>
              <h2>{m.lmu_setup_ws_preview()}</h2>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{m.lmu_setup_ws_field()}</TableHead>
                    <TableHead>{m.lmu_setup_ws_original()}</TableHead>
                    <TableHead>{m.lmu_setup_ws_proposed()}</TableHead>
                    <TableHead>{m.lmu_setup_ws_clicks()}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preview.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell>{item.id}</TableCell>
                      <TableCell>{item.before}</TableCell>
                      <TableCell>{item.after}</TableCell>
                      <TableCell>
                        {item.delta > 0 ? "+" : ""}
                        {item.delta}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </section>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="app-outline"
              onClick={() => {
                setPending(new Map());
                setError(null);
              }}
              disabled={!dirty || save.isPending}
            >
              {m.lmu_setup_ws_reset()}
            </Button>
            <Button variant="app-primary" onClick={openSaveDialog} disabled={!dirty || save.isPending}>
              {m.lmu_setup_ws_save_download()}
            </Button>
          </div>
          {savedPath === current.source.path && <p role="status">{m.lmu_setup_ws_saved_path({ path: savedPath })}</p>}
          <div className="mt-4">
            <LmuSetupPages key={current.id + current.source.sha256} document={current.document} pending={pending} onStep={changeDelta} />
          </div>
        </>
      )}
      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!save.isPending) setDialogOpen(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.lmu_setup_ws_save_title()}</DialogTitle>
            <DialogDescription>{m.lmu_setup_ws_warning()}</DialogDescription>
          </DialogHeader>
          <label htmlFor="lmu-new-filename">{m.lmu_setup_ws_filename()}</label>
          <AppInput id="lmu-new-filename" value={filename} onChange={(event) => setFilename(event.target.value)} aria-invalid={!nameValid} disabled={save.isPending} />
          {!nameValid && <p role="alert">{m.lmu_setup_ws_invalid_filename()}</p>}
          {!rootExists && <p>{m.lmu_setup_ws_save_requires_root()}</p>}
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} disabled={save.isPending} />
            {m.lmu_setup_ws_acknowledge()}
          </label>
          {error && <p role="alert">{m.lmu_setup_ws_error({ message: error })}</p>}
          <DialogFooter>
            <Button variant="app-outline" onClick={download} disabled={!acknowledged || !nameValid || !dirty || save.isPending}>
              {m.lmu_setup_ws_download()}
            </Button>
            <Button variant="app-primary" onClick={() => void saveGame()} disabled={!acknowledged || !nameValid || !sourceValid || !rootExists || !dirty || save.isPending}>
              {save.isPending ? m.lmu_setup_ws_saving() : m.lmu_setup_ws_save_game()}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  );
}
