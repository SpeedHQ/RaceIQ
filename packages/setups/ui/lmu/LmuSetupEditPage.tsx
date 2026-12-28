import { type ComponentType, type FormEvent, useMemo, useRef, useState } from "react";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import { getSvmCapabilities } from "@raceiq/game-lmu-metadata/setups/capabilities";
import { type SvmDocument, type SvmEdit, writeSVM } from "@raceiq/game-lmu-metadata/setups/svm";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { type LmuSetupContent, useLmuSetupContent, useLmuSetupFiles, useSaveLmuSetup } from "../queries/lmu-setups";
import { SetupEditor } from "../setup-tune/SetupEditor";
import type { SetupStageProps } from "../setup-tune/setup-parts";
import { LmuSetupSaveDialog } from "./LmuSetupSaveDialog";
import { lmuSetupEditorAdapter, lmuSetupSections } from "./lmu-setup-editor-adapter";
import { parseLmuSetupContent, withSvmExtension } from "./lmu-setup-file";

type Stage = ComponentType<SetupStageProps>;

export function LmuSetupEditPage({ path, stage }: { path: string | undefined; stage: Stage }) {
  const content = useLmuSetupContent(path);
  const parsed = useMemo(() => (content.data ? parseLmuSetupContent(content.data) : null), [content.data]);
  if (!path) return <SetupUnavailable error={m.import_select_continue()} />;
  const error = content.error?.message ?? parsed?.error;
  if (error) return <SetupUnavailable error={error} />;
  if (!content.data || !parsed?.document) return <p role="status" className="p-4">{m.common_loading()}</p>;
  return <OpenedSetup key={`${content.data.path} ${content.data.sha256}`} content={content.data} document={parsed.document} stage={stage} />;
}

function SetupUnavailable({ error }: { error: string }) {
  const navigate = useNavigate();
  return (
    <main className="flex flex-col items-start gap-4 p-4">
      <p role="alert">{error}</p>
      <Button variant="app-outline" size="app-md" onClick={() => void navigate({ to: "/lmu/setups" })}>{m.tab_setups()}</Button>
    </main>
  );
}

/** Click indices the player can change, as they are in the file. */
function editableClicks(sections: ReturnType<typeof lmuSetupSections>): Record<string, number> {
  return Object.fromEntries(sections.flatMap((section) => section.rows.flatMap((row) => (row.knob && !row.fixed && row.num !== undefined ? [[row.knob, row.num]] : []))));
}

function downloadSetup(document: SvmDocument, edits: readonly SvmEdit[], fileName: string) {
  const bytes = writeSVM(document, edits);
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" }));
  const anchor = window.document.createElement("a");
  anchor.href = url;
  anchor.download = withSvmExtension(fileName);
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function useSameCarSetups(path: string, document: SvmDocument) {
  const listing = useLmuSetupFiles();
  const files = listing.data?.files ?? [];
  return {
    canSaveToGame: Boolean(listing.data?.baseDir) && files.some((file) => file.path === path && !file.error),
    folderExists: Boolean(listing.data?.baseDir),
    otherSetups: files
      .filter((file) => file.path !== path && !file.error && (document.carId ? file.carId === document.carId : file.carName === document.carName))
      .map((file) => ({ id: file.path, name: file.trackFolder ? `${file.fileName} \u00b7 ${file.trackName}` : file.fileName })),
  };
}

function OpenedSetup({ content, document, stage }: { content: LmuSetupContent; document: SvmDocument; stage: Stage }) {
  const navigate = useNavigate();
  const save = useSaveLmuSetup();
  const { canSaveToGame, folderExists, otherSetups } = useSameCarSetups(content.path, document);
  const sections = useMemo(() => lmuSetupSections(document, { lockedReasons: true }), [document]);
  const original = useMemo(() => editableClicks(sections), [sections]);
  const [clicks, setClicks] = useState(original);
  const [saveOpen, setSaveOpen] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const saved = useRef(false);
  const edits = Object.keys(original).flatMap((id): SvmEdit[] => {
    const delta = clicks[id]! - original[id]!;
    return delta === 0 ? [] : [{ id, delta }];
  });
  const edited = edits.length > 0;
  const blocker = useBlocker({ shouldBlockFn: () => edited && !saved.current, enableBeforeUnload: () => edited && !saved.current, withResolver: true });

  const change = (id: string, click: number | undefined) => {
    if (save.isPending || click === undefined || !Number.isSafeInteger(click) || click < 0 || !(id in original)) return;
    setClicks((current) => ({ ...current, [id]: click }));
  };
  const openSaveDialog = (event: FormEvent) => {
    event.preventDefault();
    save.reset();
    setDownloadError(null);
    setSaveOpen(true);
  };
  const saveToGame = (fileName: string) => save.mutate(
    { source: { kind: "file", path: content.path, sha256: content.sha256 }, fileName, edits },
    {
      onSuccess: (created) => {
        saved.current = true;
        void navigate({ to: "/lmu/setups/edit", search: { path: created.path }, replace: true });
      },
    },
  );
  const download = (fileName: string) => {
    try {
      downloadSetup(document, edits, fileName);
      setSaveOpen(false);
    } catch (reason) {
      setDownloadError(reason instanceof Error ? reason.message : m.lmu_setup_ws_download_failed());
    }
  };

  return (
    <>
      <form className="h-full" noValidate onSubmit={openSaveDialog}>
        <SetupEditor
          adapter={lmuSetupEditorAdapter}
          sections={sections}
          settings={clicks}
          savedSettings={original}
          originalKnobs={original}
          carId={document.carId}
          stage={stage}
          onChange={change}
          name={content.fileName}
          detailsUnsaved={false}
          canSave={edited && !save.isPending}
          saving={save.isPending}
          details={<SetupDetails path={content.path} document={document} />}
          otherSetups={otherSetups}
          onOpenSetup={(path) => void navigate({ to: "/lmu/setups/edit", search: { path } })}
          onCancel={() => void navigate({ to: "/lmu/setups" })}
          actions={<Button type="button" variant="app-outline" size="app-sm" disabled={!edited || save.isPending} onClick={() => setClicks(original)}>{m.lmu_setup_ws_reset()}</Button>}
          notice={<p className="px-4 py-2 text-app-detail text-app-text-muted">{document.identityWarning ? `${document.identityWarning} ` : ""}{m.lmu_setup_ws_warning()}</p>}
        />
      </form>
      {saveOpen && (
        <LmuSetupSaveDialog
          initialName={`${content.fileName.replace(/\.svm$/i, "")}-raceiq.svm`}
          folderExists={folderExists}
          canSaveToGame={canSaveToGame}
          saving={save.isPending}
          error={downloadError ?? save.error?.message}
          onSave={saveToGame}
          onDownload={download}
          onClose={() => setSaveOpen(false)}
        />
      )}
      <Dialog open={blocker.status === "blocked"} onOpenChange={(open) => { if (!open) blocker.reset?.(); }}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{m.lmu_setup_ws_discard_title()}</DialogTitle>
            <DialogDescription>{m.lmu_setup_ws_discard_description()}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="app-outline" size="app-md" onClick={() => blocker.reset?.()}>{m.lmu_setup_ws_keep_edits()}</Button>
            <Button variant="app-danger" size="app-md" onClick={() => blocker.proceed?.()}>{m.lmu_setup_ws_discard_switch()}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function SetupDetails({ path, document }: { path: string; document: SvmDocument }) {
  const { architecture } = getSvmCapabilities(document);
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2">
      <dt className="text-app-text-muted">{m.label_car()}</dt>
      <dd>{document.carName}</dd>
      <dt className="text-app-text-muted">{m.label_category()}</dt>
      <dd>{[document.className, architecture].filter(Boolean).join(" \u00b7 ") || m.lmu_setup_ws_unknown()}</dd>
      <dt className="text-app-text-muted">{m.experiment_base_file()}</dt>
      <dd className="break-all">{path}</dd>
    </dl>
  );
}
