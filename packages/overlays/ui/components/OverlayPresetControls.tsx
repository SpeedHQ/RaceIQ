import { useState } from "react";
import { getAllGames } from "@raceiq/shared/games/registry";
import type { OverlayHostMonitor } from "../../contracts/layout";
import { MAX_OVERLAY_PRESETS_PER_GAME, OVERLAY_PRESET_NAME_MAX_LENGTH, type OverlayPresetV1 } from "../../contracts/presets";
import { useOverlayHost } from "../hooks/useOverlayHost";
import { useOverlayPresets } from "../hooks/useOverlayPresets";
import { OVERLAY_STARTER_KINDS, starterPresetLayout, type OverlayScreenSize, type OverlayStarterKind } from "../lib/overlay-starter-presets";
import type { OverlayLayoutDraft } from "./OverlayEditToolbar";
import { m } from "@raceiq/client-platform/messages";
import { useGameStore } from "@raceiq/client-platform/stores/game";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { Input } from "@raceiq/client-ui/input";

const STARTER_PREFIX = "starter:";
const SELECT_CLASS = "mt-1 block w-full rounded-md border border-app-border bg-app-surface px-2 py-1.5 text-sm";

function starterLabel(kind: OverlayStarterKind): string {
  return kind === "race" ? m.overlays_presets_starter_race() : m.overlays_presets_starter_practice();
}

function failureMessage(error: unknown, fallback: string): string {
  const code = error instanceof Error ? error.message : "";
  if (code === "duplicate-name") return m.overlays_presets_error_duplicate();
  if (code === "preset-limit") return m.overlays_presets_error_limit({ max: MAX_OVERLAY_PRESETS_PER_GAME });
  return fallback;
}

interface PresetSelection {
  userPreset: OverlayPresetV1 | null;
  starterKind: OverlayStarterKind;
  value: string;
  label: string;
}

function resolveSelection(selection: string, presets: readonly OverlayPresetV1[]): PresetSelection {
  const userPreset = presets.find((preset) => preset.id === selection) ?? null;
  const starterKind = selection.startsWith(STARTER_PREFIX) ? (selection.slice(STARTER_PREFIX.length) as OverlayStarterKind) : "race";
  return {
    userPreset,
    starterKind,
    value: userPreset ? userPreset.id : `${STARTER_PREFIX}${starterKind}`,
    label: userPreset ? userPreset.name : starterLabel(starterKind),
  };
}

function PresetSelectors({ games, gameId, selectedValue, presets, onGameChange, onPresetChange }: {
  games: readonly { id: string; displayName: string }[];
  gameId: string;
  selectedValue: string;
  presets: readonly OverlayPresetV1[];
  onGameChange: (gameId: string) => void;
  onPresetChange: (selection: string) => void;
}) {
  return <div className="grid grid-cols-2 gap-2">
    <label className="block text-xs font-medium">{m.overlays_presets_game()}
      <select aria-label={m.overlays_presets_game()} className={SELECT_CLASS} value={gameId} onChange={(event) => onGameChange(event.target.value)}>
        {games.map((game) => <option key={game.id} value={game.id}>{game.displayName}</option>)}
      </select>
    </label>
    <label className="block text-xs font-medium">{m.overlays_presets_preset()}
      <select aria-label={m.overlays_presets_preset()} className={SELECT_CLASS} value={selectedValue} onChange={(event) => onPresetChange(event.target.value)}>
        <optgroup label={m.overlays_presets_group_starters()}>
          {OVERLAY_STARTER_KINDS.map((kind) => <option key={kind} value={`${STARTER_PREFIX}${kind}`}>{starterLabel(kind)}</option>)}
        </optgroup>
        {presets.length > 0 && <optgroup label={m.overlays_presets_group_saved()}>
          {presets.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
        </optgroup>}
      </select>
    </label>
  </div>;
}

function PresetActions({ busy, naming, hasUserPreset, onLoad, onSaveAs, onOverwrite, onDelete }: {
  busy: boolean;
  naming: boolean;
  hasUserPreset: boolean;
  onLoad: () => void;
  onSaveAs: () => void;
  onOverwrite: () => void;
  onDelete: () => void;
}) {
  return <div className="flex flex-wrap items-center gap-2">
    <Button type="button" size="sm" variant="app-primary" disabled={busy} onClick={onLoad}>{m.overlays_presets_load()}</Button>
    <Button type="button" size="sm" variant="app-outline" disabled={busy || naming} onClick={onSaveAs}>{m.overlays_presets_save_as()}</Button>
    {hasUserPreset && <>
      <Button type="button" size="sm" variant="app-outline" disabled={busy} onClick={onOverwrite}>{m.overlays_presets_overwrite()}</Button>
      <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={onDelete}>{m.overlays_presets_delete()}</Button>
    </>}
  </div>;
}

function PresetStatus({ loading, loadFailed, saveError, deleteFailed }: { loading: boolean; loadFailed: boolean; saveError: unknown; deleteFailed: boolean }) {
  return <>
    {loading && <p className="text-xs text-app-text-muted">{m.overlays_presets_loading()}</p>}
    {loadFailed && <p role="alert" className="text-xs text-destructive">{m.overlays_presets_load_error()}</p>}
    {saveError != null && <p role="alert" className="text-xs text-destructive">{failureMessage(saveError, m.overlays_presets_error_generic())}</p>}
    {deleteFailed && <p role="alert" className="text-xs text-destructive">{m.overlays_presets_delete_error()}</p>}
  </>;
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

function PresetConfirmDialog({ confirm, label, onClose, onDelete, onLoad }: {
  confirm: "load" | "delete" | null;
  label: string;
  onClose: () => void;
  onDelete: () => void;
  onLoad: () => void;
}) {
  const deleting = confirm === "delete";
  return <Dialog open={confirm !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{deleting ? m.overlays_presets_confirm_delete_title() : m.overlays_presets_confirm_load_title()}</DialogTitle>
        <DialogDescription>{deleting ? m.overlays_presets_confirm_delete_body({ name: label }) : m.overlays_presets_confirm_load_body({ name: label })}</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button type="button" variant="app-outline" onClick={onClose}>{m.overlays_presets_cancel()}</Button>
        {deleting
          ? <Button type="button" variant="destructive" onClick={onDelete}>{m.overlays_presets_delete()}</Button>
          : <Button type="button" variant="app-primary" onClick={onLoad}>{m.overlays_presets_load()}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function primaryScreenSize(monitors: readonly OverlayHostMonitor[]): OverlayScreenSize {
  const primary = monitors.find((monitor) => monitor.primary) ?? monitors[0];
  if (primary) return { width: primary.width, height: primary.height };
  const ratio = window.devicePixelRatio || 1;
  return { width: Math.round(window.screen.width * ratio), height: Math.round(window.screen.height * ratio) };
}

export function OverlayPresetControls({ draft }: { draft: OverlayLayoutDraft }) {
  const games = getAllGames();
  const activeGameId = useGameStore((state) => state.gameId);
  const [chosenGameId, setChosenGameId] = useState<string | null>(null);
  const [selection, setSelection] = useState(`${STARTER_PREFIX}race`);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [confirm, setConfirm] = useState<"load" | "delete" | null>(null);

  const gameId = chosenGameId ?? activeGameId ?? games[0]?.id ?? null;
  const { query, save, remove } = useOverlayPresets(gameId ?? "");
  const monitors = useOverlayHost().status?.monitors ?? [];
  if (gameId === null) return null;

  const presets = query.data ?? [];
  const { userPreset, starterKind, value: selectedValue, label: selectedLabel } = resolveSelection(selection, presets);
  const busy = save.isPending || remove.isPending;

  function resetResults() {
    save.reset();
    remove.reset();
  }
  function load() {
    const layout = userPreset ? userPreset.layout : starterPresetLayout(starterKind, gameId!, draft.layout.unit, primaryScreenSize(monitors));
    draft.edit(() => layout);
  }
  function requestLoad() {
    if (draft.dirty) setConfirm("load");
    else load();
  }
  function saveAs() {
    const id = crypto.randomUUID();
    save.mutate({ id, name: name.trim(), layout: draft.layout }, {
      onSuccess: () => { setSelection(id); setNaming(false); setName(""); },
    });
  }
  function overwrite() {
    if (userPreset) save.mutate({ id: userPreset.id, name: userPreset.name, layout: draft.layout });
  }
  function deleteSelected() {
    if (!userPreset) return;
    remove.mutate(userPreset.id, { onSuccess: () => setSelection(`${STARTER_PREFIX}race`) });
    setConfirm(null);
  }
  function changeGame(nextGameId: string) {
    setChosenGameId(nextGameId);
    setSelection(`${STARTER_PREFIX}race`);
    setNaming(false);
    resetResults();
  }

  return <section aria-label={m.overlays_presets_title()} className="space-y-2">
    <h2 className="text-sm font-semibold">{m.overlays_presets_title()}</h2>
    <PresetSelectors games={games} gameId={gameId} selectedValue={selectedValue} presets={presets} onGameChange={changeGame}
      onPresetChange={(next) => { setSelection(next); resetResults(); }} />
    <PresetActions busy={busy} naming={naming} hasUserPreset={userPreset !== null} onLoad={requestLoad}
      onSaveAs={() => { resetResults(); setNaming(true); }}
      onOverwrite={() => { resetResults(); overwrite(); }}
      onDelete={() => { resetResults(); setConfirm("delete"); }} />
    {naming && <SaveAsForm name={name} busy={busy} saving={save.isPending} onSubmit={saveAs}
      onNameChange={(next) => { setName(next); save.reset(); }}
      onCancel={() => { setNaming(false); setName(""); save.reset(); }} />}
    <PresetStatus loading={query.isPending} loadFailed={query.isError} saveError={save.isError ? save.error : null} deleteFailed={remove.isError} />
    <PresetConfirmDialog confirm={confirm} label={selectedLabel} onClose={() => setConfirm(null)} onDelete={deleteSelected}
      onLoad={() => { setConfirm(null); load(); }} />
  </section>;
}
