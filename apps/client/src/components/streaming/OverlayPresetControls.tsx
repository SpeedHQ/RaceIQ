import { useState } from "react";
import { getAllGames } from "@raceiq/shared/games/registry";
import { MAX_OVERLAY_PRESETS_PER_GAME, OVERLAY_PRESET_NAME_MAX_LENGTH } from "@raceiq/shared/overlays/presets";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useOverlayPresets } from "@/hooks/useOverlayPresets";
import { OVERLAY_STARTER_KINDS, starterPresetLayout, type OverlayStarterKind } from "@/lib/overlay-starter-presets";
import { m } from "@/paraglide/messages";
import { useGameStore } from "@/stores/game";
import type { OverlayLayoutDraft } from "./OverlayEditToolbar";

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
  if (gameId === null) return null;

  const presets = query.data ?? [];
  const userPreset = presets.find((preset) => preset.id === selection) ?? null;
  const starterKind = selection.startsWith(STARTER_PREFIX) ? (selection.slice(STARTER_PREFIX.length) as OverlayStarterKind) : "race";
  const selectedValue = userPreset ? userPreset.id : `${STARTER_PREFIX}${starterKind}`;
  const selectedLabel = userPreset ? userPreset.name : starterLabel(starterKind);
  const busy = save.isPending || remove.isPending;
  const trimmedName = name.trim();

  function resetResults() {
    save.reset();
    remove.reset();
  }
  function load() {
    const layout = userPreset ? userPreset.layout : starterPresetLayout(starterKind, gameId!, draft.layout.unit);
    draft.edit(() => layout);
  }
  function requestLoad() {
    if (draft.dirty) setConfirm("load");
    else load();
  }
  function saveAs() {
    const id = crypto.randomUUID();
    save.mutate({ id, name: trimmedName, layout: draft.layout }, {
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

  return <section aria-label={m.overlays_presets_title()} className="space-y-2">
    <h2 className="text-sm font-semibold">{m.overlays_presets_title()}</h2>
    <div className="grid grid-cols-2 gap-2">
      <label className="block text-xs font-medium">{m.overlays_presets_game()}
        <select aria-label={m.overlays_presets_game()} className={SELECT_CLASS} value={gameId}
          onChange={(event) => { setChosenGameId(event.target.value); setSelection(`${STARTER_PREFIX}race`); setNaming(false); resetResults(); }}>
          {games.map((game) => <option key={game.id} value={game.id}>{game.displayName}</option>)}
        </select>
      </label>
      <label className="block text-xs font-medium">{m.overlays_presets_preset()}
        <select aria-label={m.overlays_presets_preset()} className={SELECT_CLASS} value={selectedValue}
          onChange={(event) => { setSelection(event.target.value); resetResults(); }}>
          <optgroup label={m.overlays_presets_group_starters()}>
            {OVERLAY_STARTER_KINDS.map((kind) => <option key={kind} value={`${STARTER_PREFIX}${kind}`}>{starterLabel(kind)}</option>)}
          </optgroup>
          {presets.length > 0 && <optgroup label={m.overlays_presets_group_saved()}>
            {presets.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
          </optgroup>}
        </select>
      </label>
    </div>
    {query.isPending && <p className="text-xs text-app-text-muted">{m.overlays_presets_loading()}</p>}
    {query.isError && <p role="alert" className="text-xs text-destructive">{m.overlays_presets_load_error()}</p>}
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" variant="app-primary" disabled={busy} onClick={requestLoad}>{m.overlays_presets_load()}</Button>
      <Button type="button" size="sm" variant="app-outline" disabled={busy || naming} onClick={() => { resetResults(); setNaming(true); }}>{m.overlays_presets_save_as()}</Button>
      {userPreset && <>
        <Button type="button" size="sm" variant="app-outline" disabled={busy} onClick={() => { resetResults(); overwrite(); }}>{m.overlays_presets_overwrite()}</Button>
        <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => { resetResults(); setConfirm("delete"); }}>{m.overlays_presets_delete()}</Button>
      </>}
    </div>
    {naming && <form className="flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); if (trimmedName) saveAs(); }}>
      <label className="block min-w-0 flex-1 text-xs font-medium">{m.overlays_presets_name_label()}
        <Input aria-label={m.overlays_presets_name_label()} autoFocus maxLength={OVERLAY_PRESET_NAME_MAX_LENGTH} value={name} placeholder={m.overlays_presets_name_placeholder()}
          onChange={(event) => { setName(event.target.value); save.reset(); }} />
      </label>
      <Button type="submit" size="sm" variant="app-primary" disabled={busy || trimmedName === ""}>{save.isPending ? m.overlays_presets_saving() : m.overlays_presets_save()}</Button>
      <Button type="button" size="sm" variant="app-outline" disabled={busy} onClick={() => { setNaming(false); setName(""); save.reset(); }}>{m.overlays_presets_cancel()}</Button>
    </form>}
    {save.isError && <p role="alert" className="text-xs text-destructive">{failureMessage(save.error, m.overlays_presets_error_generic())}</p>}
    {remove.isError && <p role="alert" className="text-xs text-destructive">{m.overlays_presets_delete_error()}</p>}

    <Dialog open={confirm !== null} onOpenChange={(open) => { if (!open) setConfirm(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{confirm === "delete" ? m.overlays_presets_confirm_delete_title() : m.overlays_presets_confirm_load_title()}</DialogTitle>
          <DialogDescription>{confirm === "delete" ? m.overlays_presets_confirm_delete_body({ name: selectedLabel }) : m.overlays_presets_confirm_load_body({ name: selectedLabel })}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="app-outline" onClick={() => setConfirm(null)}>{m.overlays_presets_cancel()}</Button>
          {confirm === "delete"
            ? <Button type="button" variant="destructive" onClick={deleteSelected}>{m.overlays_presets_delete()}</Button>
            : <Button type="button" variant="app-primary" onClick={() => { setConfirm(null); load(); }}>{m.overlays_presets_load()}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>;
}
