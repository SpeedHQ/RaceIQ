import { useState } from "react";
import type { SvmDocument } from "@raceiq/game-lmu-metadata/setups/svm";
import { m } from "@raceiq/client-platform/messages";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { type LmuSetupTrack, useSaveLmuSetup } from "../queries/lmu-setups";
import { encodeBase64, isValidLmuFilename, readLmuSetupUpload } from "./lmu-setup-file";
import { ROOT_FOLDER } from "./lmu-setup-folders";

interface PickedSetup {
  fileName: string;
  bytes: Uint8Array;
  document: SvmDocument;
}

export function LmuSetupImportDialog({ tracks, folderExists, initialFolder, onClose, onImported }: {
  tracks: readonly LmuSetupTrack[];
  folderExists: boolean;
  /** ROOT_FOLDER, a track folder, or empty when nothing is picked yet. */
  initialFolder: string;
  onClose: () => void;
  onImported: (path: string) => void;
}) {
  const save = useSaveLmuSetup();
  const [picked, setPicked] = useState<PickedSetup | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [folder, setFolder] = useState(initialFolder);
  const [name, setName] = useState("");
  const nameValid = name === "" || isValidLmuFilename(name);
  const error = fileError ?? save.error?.message;

  const pick = async (file: File | undefined) => {
    setPicked(null);
    setFileError(null);
    save.reset();
    if (!file) return;
    try {
      const upload = await readLmuSetupUpload(file);
      setPicked({ fileName: file.name, ...upload });
      setName(file.name);
    } catch (reason) {
      setFileError(reason instanceof Error ? reason.message : m.lmu_setup_ws_upload_invalid());
    }
  };
  const importSetup = () => {
    if (!picked) return;
    save.mutate(
      { source: { kind: "upload", contentBase64: encodeBase64(picked.bytes), trackFolder: folder === ROOT_FOLDER ? "" : folder }, fileName: name || picked.fileName, edits: [] },
      { onSuccess: (saved) => onImported(saved.path) },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) onClose(); }}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{m.import_import_setup()}</DialogTitle>
          <DialogDescription>{m.lmu_setup_ws_upload_hint()}</DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-3">
          <AppInput type="file" accept=".svm" aria-label={m.lmu_setup_ws_upload()} disabled={save.isPending} onChange={(event) => void pick(event.currentTarget.files?.[0])} />
          {picked && (
            <div>
              <p className="font-semibold">{picked.document.carName}</p>
              <p className="text-app-text-muted">{picked.document.className}</p>
            </div>
          )}
          <SearchSelect
            value={folder}
            onChange={setFolder}
            options={[{ value: ROOT_FOLDER, label: m.lmu_setup_ws_root_folder() }, ...tracks.map((track) => ({ value: track.folder, label: track.trackName }))]}
            ariaLabel={m.lmu_setup_ws_track_folder()}
            placeholder={m.lmu_setup_ws_track_folder()}
            disabled={!folderExists || save.isPending}
          />
          <label className="flex flex-col gap-1.5" htmlFor="lmu-import-filename">
            {m.lmu_setup_ws_filename()}
            <AppInput id="lmu-import-filename" value={name} placeholder={m.lmu_setup_ws_import_filename_hint()} aria-invalid={!nameValid} disabled={save.isPending} onChange={(event) => { setName(event.currentTarget.value); save.reset(); }} />
          </label>
          {!nameValid && <p role="alert" className="text-status-danger">{m.lmu_setup_ws_invalid_filename()}</p>}
          {!folderExists && <p role="alert" className="text-status-danger">{m.lmu_setup_ws_missing_root()}</p>}
          {error && <p role="alert" className="text-status-danger">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="app-outline" size="app-md" disabled={save.isPending} onClick={onClose}>{m.common_cancel()}</Button>
          <Button variant="app-primary" size="app-md" disabled={!picked || !folderExists || !folder || !nameValid || save.isPending} onClick={importSetup}>{save.isPending ? m.lmu_setup_ws_saving() : m.setup_import_button()}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
