import type { GameId } from "@raceiq/shared/games/ids";
import { useState } from "react";
import { getAllGames } from "@raceiq/shared/games/registry";
import { starterSelection, type OverlayLayoutSelection } from "../../contracts/active-layout";
import { OVERLAY_STARTER_KINDS } from "../../contracts/overlay-starter-presets";
import { OVERLAY_PRESET_NAME_MAX_LENGTH, type OverlayPresetV1 } from "../../contracts/presets";
import type { OverlayLayoutDraft } from "../hooks/useOverlayLayout";
import type { OverlayPageDocument } from "../hooks/useOverlayPageDocument";
import { useOverlayPresetMutations } from "../hooks/useOverlayPresets";
import { layoutFailureMessage, layoutLabel, overlayGameName, starterLabel } from "../lib/overlay-layout-copy";
import type { OverlayLayoutDocument } from "../lib/overlay-layout-document";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { Input } from "@raceiq/client-ui/input";

const SELECT_CLASS = "mt-1 block w-full rounded-md border border-app-border bg-app-surface px-2 py-1.5 text-sm";

function LayoutSelectors({ gameId, document, activeSelection, presets, busy, onGameChange, onLayoutChange }: {
  gameId: GameId;
  document: OverlayLayoutDocument | null;
  activeSelection: OverlayLayoutSelection | null;
  presets: readonly OverlayPresetV1[];
  busy: boolean;
  onGameChange: (gameId: GameId) => void;
  onLayoutChange: (selection: OverlayLayoutSelection) => void;
}) {
  const option = (selection: OverlayLayoutSelection, name: string | null) => {
    const label = layoutLabel(selection, name);
    return <option key={selection} value={selection}>{selection === activeSelection ? m.overlays_presets_active_option({ name: label }) : label}</option>;
  };
  const starters = OVERLAY_STARTER_KINDS.map(starterSelection);
  const unlisted = document && !starters.some((selection) => selection === document.selection) && !presets.some((preset) => preset.id === document.selection) ? document : null;
  return <div className="grid grid-cols-2 gap-2">
    <label className="block text-xs font-medium">{m.overlays_presets_game()}
      <select aria-label={m.overlays_presets_game()} className={SELECT_CLASS} disabled={busy} value={gameId} onChange={(event) => onGameChange(event.target.value as GameId)}>
        {getAllGames().map((game) => <option key={game.id} value={game.id}>{game.displayName}</option>)}
      </select>
    </label>
    <label className="block text-xs font-medium">{m.overlays_presets_preset()}
      <select aria-label={m.overlays_presets_preset()} className={SELECT_CLASS} disabled={busy || !document} value={document?.selection ?? ""} onChange={(event) => onLayoutChange(event.target.value)}>
        <optgroup label={m.overlays_presets_group_starters()}>
          {OVERLAY_STARTER_KINDS.map((kind) => option(starterSelection(kind), starterLabel(kind)))}
        </optgroup>
        {(presets.length > 0 || unlisted) && <optgroup label={m.overlays_presets_group_saved()}>
          {unlisted && option(unlisted.selection, unlisted.name)}
          {presets.map((preset) => option(preset.id, preset.name))}
        </optgroup>}
      </select>
    </label>
  </div>;
}

function SaveAsForm({ name, busy, saving, onNameChange, onSubmit, onCancel }: {
  name: string;
  busy: boolean;
  saving: boolean;
  onNameChange: (name: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const trimmedName = name.trim();
  return <form className="flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); if (trimmedName) onSubmit(); }}>
    <label className="block min-w-0 flex-1 text-xs font-medium">{m.overlays_presets_name_label()}
      <Input aria-label={m.overlays_presets_name_label()} autoFocus maxLength={OVERLAY_PRESET_NAME_MAX_LENGTH} value={name} placeholder={m.overlays_presets_name_placeholder()}
        onChange={(event) => onNameChange(event.target.value)} />
    </label>
    <Button type="submit" size="sm" variant="app-primary" disabled={busy || trimmedName === ""}>{saving ? m.overlays_presets_saving() : m.overlays_presets_save()}</Button>
    <Button type="button" size="sm" variant="app-outline" disabled={busy} onClick={onCancel}>{m.overlays_presets_cancel()}</Button>
  </form>;
}

function DeleteDialog({ open, label, onClose, onDelete }: { open: boolean; label: string; onClose: () => void; onDelete: () => void }) {
  return <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{m.overlays_presets_confirm_delete_title()}</DialogTitle>
        <DialogDescription>{m.overlays_presets_confirm_delete_body({ name: label })}</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button type="button" variant="app-outline" onClick={onClose}>{m.overlays_presets_cancel()}</Button>
        <Button type="button" variant="destructive" onClick={onDelete}>{m.overlays_presets_delete()}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function UnsavedDialog({ open, label, starterGame, onStay, onDiscard, onSave }: {
  open: boolean;
  label: string;
  /** Game that will use the copy when the edited layout is a starter. */
  starterGame: string | null;
  onStay: () => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
  return <Dialog open={open} onOpenChange={(next) => { if (!next) onStay(); }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{m.overlays_presets_unsaved_title()}</DialogTitle>
        <DialogDescription>
          {m.overlays_presets_unsaved_body({ name: label })}
          {starterGame !== null && ` ${m.overlays_presets_starter_hint({ name: label, game: starterGame })}`}
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button type="button" variant="app-outline" onClick={onStay}>{m.overlays_presets_unsaved_stay()}</Button>
        <Button type="button" variant="destructive" onClick={onDiscard}>{m.overlays_streaming_editor_discard()}</Button>
        <Button type="button" variant="app-primary" onClick={onSave}>{m.overlays_streaming_editor_save()}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function OverlayPresetControls({ page, gameId, draft }: { page: OverlayPageDocument; gameId: GameId; draft: OverlayLayoutDraft }) {
  const { document, dirty } = draft;
  const presets = page.presets.data ?? [];
  const { save: saveCopy, remove } = useOverlayPresetMutations(gameId);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [leavingFor, setLeavingFor] = useState<{ gameId: GameId; selection: OverlayLayoutSelection | null } | null>(null);

  const busy = draft.save.isPending || draft.activate.isPending || saveCopy.isPending || remove.isPending;
  const label = document ? layoutLabel(document.selection, document.name) : "";
  const gameName = overlayGameName(gameId);
  const deletable = document !== null && presets.some((preset) => preset.id === document.selection);

  function closeNaming() {
    setNaming(false);
    setName("");
    saveCopy.reset();
  }
  function show(nextGameId: GameId, selection: OverlayLayoutSelection | null) {
    closeNaming();
    remove.reset();
    page.pick(nextGameId, selection);
  }
  function discardAndShow(nextGameId: GameId, selection: OverlayLayoutSelection | null) {
    draft.discard();
    show(nextGameId, selection);
  }
  function requestShow(nextGameId: GameId, selection: OverlayLayoutSelection | null) {
    if (dirty) setLeavingFor({ gameId: nextGameId, selection });
    else discardAndShow(nextGameId, selection);
  }
  function saveAs() {
    const id = crypto.randomUUID();
    saveCopy.mutate({ id, name: name.trim(), layout: draft.layout }, { onSuccess: () => discardAndShow(gameId, id) });
  }
  /** Stops the page from following the running game, so a dialog keeps acting on the layout it was opened for. */
  function holdShown() {
    if (document) page.pick(document.gameId, document.selection);
  }
  function deleteShown() {
    setConfirmDelete(false);
    if (document) remove.mutate(document.selection, { onSuccess: () => discardAndShow(gameId, null) });
  }

  return <section aria-label={m.overlays_presets_title()} className="space-y-2">
    <h2 className="text-sm font-semibold">{m.overlays_presets_title()}</h2>
    <LayoutSelectors gameId={gameId} document={document} activeSelection={page.activeSelection} presets={presets} busy={busy}
      onGameChange={(next) => requestShow(next, null)} onLayoutChange={(next) => requestShow(gameId, next)} />
    <div className="flex flex-wrap items-center gap-2">
      {document && !document.active && <Button type="button" size="sm" variant="app-primary" disabled={busy} onClick={draft.use}>{m.overlays_presets_use_for({ game: gameName })}</Button>}
      <Button type="button" size="sm" variant="app-outline" disabled={busy || naming || !document} onClick={() => { holdShown(); setNaming(true); }}>{m.overlays_presets_save_as()}</Button>
      {deletable && <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => { holdShown(); remove.reset(); setConfirmDelete(true); }}>{m.overlays_presets_delete()}</Button>}
    </div>
    {naming && <SaveAsForm name={name} busy={busy} saving={saveCopy.isPending} onSubmit={saveAs}
      onNameChange={(next) => { setName(next); saveCopy.reset(); }} onCancel={closeNaming} />}
    {page.presets.isPending && <p className="text-xs text-app-text-muted">{m.overlays_presets_loading()}</p>}
    {page.presets.isError && <p role="alert" className="text-xs text-destructive">{m.overlays_presets_load_error()}</p>}
    {draft.activate.isError && <p role="alert" className="text-xs text-destructive">{m.overlays_presets_activate_error({ name: label, game: gameName })}</p>}
    {saveCopy.isError && <p role="alert" className="text-xs text-destructive">{layoutFailureMessage(saveCopy.error, m.overlays_presets_error_generic())}</p>}
    {remove.isError && <p role="alert" className="text-xs text-destructive">{m.overlays_presets_delete_error()}</p>}
    <DeleteDialog open={confirmDelete} label={label} onClose={() => setConfirmDelete(false)} onDelete={deleteShown} />
    <UnsavedDialog open={leavingFor !== null} label={label} starterGame={draft.isStarter ? gameName : null} onStay={() => setLeavingFor(null)}
      onDiscard={() => { if (leavingFor) discardAndShow(leavingFor.gameId, leavingFor.selection); setLeavingFor(null); }}
      onSave={() => { if (leavingFor) draft.submit(() => show(leavingFor.gameId, leavingFor.selection)); setLeavingFor(null); }} />
  </section>;
}
