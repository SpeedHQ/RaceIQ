import { useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { isValidLmuFilename } from "./lmu-setup-file";

export function LmuSetupSaveDialog({ initialName, folderExists, canSaveToGame, saving, error, onSave, onDownload, onClose }: {
  initialName: string;
  folderExists: boolean;
  /** The game folder exists and still holds the file being edited. */
  canSaveToGame: boolean;
  saving: boolean;
  error: string | undefined;
  onSave: (fileName: string) => void;
  onDownload: (fileName: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(initialName);
  const [acknowledged, setAcknowledged] = useState(false);
  const nameValid = isValidLmuFilename(name);
  const ready = acknowledged && nameValid && !saving;
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{m.lmu_setup_ws_save_title()}</DialogTitle>
          <DialogDescription>{m.lmu_setup_ws_warning()}</DialogDescription>
        </DialogHeader>
        <label className="flex flex-col gap-1.5" htmlFor="lmu-new-filename">
          {m.lmu_setup_ws_filename()}
          <AppInput id="lmu-new-filename" value={name} aria-invalid={!nameValid} disabled={saving} onChange={(event) => setName(event.currentTarget.value)} />
        </label>
        {!nameValid && <p role="alert" className="text-status-danger">{m.lmu_setup_ws_invalid_filename()}</p>}
        {!folderExists && <p>{m.lmu_setup_ws_save_requires_root()}</p>}
        {folderExists && !canSaveToGame && <p>{m.lmu_setup_ws_save_requires_source()}</p>}
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-app-accent" checked={acknowledged} disabled={saving} onChange={(event) => setAcknowledged(event.currentTarget.checked)} />
          {m.lmu_setup_ws_acknowledge()}
        </label>
        {error && <p role="alert" className="text-status-danger">{error}</p>}
        <DialogFooter>
          <Button variant="app-outline" size="app-md" disabled={!ready} onClick={() => onDownload(name)}>{m.lmu_setup_ws_download()}</Button>
          <Button variant="app-primary" size="app-md" disabled={!ready || !canSaveToGame} onClick={() => onSave(name)}>{saving ? m.lmu_setup_ws_saving() : m.lmu_setup_ws_save_game()}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
