import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { starterKindOf } from "../../contracts/active-layout";
import { EMPTY_OVERLAY_LAYOUT, type OverlayLayoutV1 } from "../../contracts/layout";
import type { OverlayPresetV1 } from "../../contracts/presets";
import { documentName } from "../lib/overlay-layout-copy";
import { availableLayoutName, isSameDocument, type OverlayLayoutDocument } from "../lib/overlay-layout-document";
import { effectiveLayout, isDirty, layoutsEqual } from "../lib/overlay-layout-edit";
import {
  cacheActiveOverlayLayout,
  cacheOverlayPreset,
  displayedOverlayLayoutQuery,
  overlayPresetsQuery,
  putActiveOverlayLayout,
  putOverlayPreset,
  refreshOverlayLayouts,
} from "./overlay-layout-queries";
import { useOverlayPresetList } from "./useOverlayPresets";

/** What the on-screen overlay draws. The saved layouts, which hold its name, load only for editing. */
export function useDisplayedOverlayDocument(editing: boolean) {
  const query = useQuery(displayedOverlayLayoutQuery);
  const displayed = query.data;
  const presets = useOverlayPresetList(editing ? displayed?.gameId ?? null : null).data ?? [];
  const document: OverlayLayoutDocument | null = !displayed || displayed.gameId === null
    ? null
    : { ...displayed, name: documentName(displayed.selection, presets), active: true };
  return { query, document };
}

interface SavedDocument {
  preset: OverlayPresetV1;
  /** The layout is stored, but the game still uses its previous one. */
  activationFailed: boolean;
}

function useSaveOverlayDocument() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ gameId, selection, name, active, layout }: OverlayLayoutDocument): Promise<SavedDocument> => {
      const presets = await queryClient.fetchQuery({ ...overlayPresetsQuery(gameId), staleTime: 0 });
      const existing = presets.find((preset) => preset.id === selection);
      if (existing) return { preset: await putOverlayPreset(gameId, existing.id, { name: existing.name, layout }), activationFailed: false };
      if (name === null) throw new Error("not-found");

      const starter = starterKindOf(selection) !== null;
      const preset = await putOverlayPreset(gameId, starter ? crypto.randomUUID() : selection, { name: availableLayoutName(name, presets), layout });
      if (!starter && !active) return { preset, activationFailed: false };
      try {
        cacheActiveOverlayLayout(queryClient, await putActiveOverlayLayout(gameId, preset.id));
        return { preset, activationFailed: false };
      } catch (error) {
        console.error("[Overlays] Saved layout could not be made active:", error);
        return { preset, activationFailed: true };
      }
    },
    onSuccess: ({ preset }) => cacheOverlayPreset(queryClient, preset),
  });
}

function useActivateOverlayLayout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ gameId, selection }: Pick<OverlayLayoutDocument, "gameId" | "selection">) => putActiveOverlayLayout(gameId, selection),
    onSuccess: (active) => cacheActiveOverlayLayout(queryClient, active),
    onError: (_error, { gameId }) => refreshOverlayLayouts(queryClient, gameId),
  });
}

interface Draft extends OverlayLayoutDocument {
  /** Stored layout when the first edit began; used to flag remote changes. */
  base: OverlayLayoutV1;
}

/**
 * Unsaved edits on top of the shown layout, saved exactly as shown. A draft stays bound to the game
 * and layout it was started on, whatever `shown` becomes. `onStored` reports the layout a save wrote,
 * which is a new one when a starter was edited.
 */
export function useOverlayLayoutDraft(shown: OverlayLayoutDocument | null, onStored?: (stored: OverlayLayoutDocument) => void) {
  const save = useSaveOverlayDocument();
  const activate = useActivateOverlayLayout();
  const [draft, setDraft] = useState<Draft | null>(null);
  const showsDraft = draft !== null && shown !== null && isSameDocument(draft, shown);
  const document: OverlayLayoutDocument | null = showsDraft ? { ...shown, layout: draft.layout } : draft ?? shown;
  const stored = draft && !showsDraft ? draft.base : shown?.layout ?? EMPTY_OVERLAY_LAYOUT;
  const layout = effectiveLayout(draft?.layout ?? null, stored);
  const dirty = isDirty(draft?.layout ?? null, stored);
  const isStarter = document !== null && starterKindOf(document.selection) !== null;

  function resetResults() {
    save.reset();
    activate.reset();
  }
  function edit(change: (current: OverlayLayoutV1) => OverlayLayoutV1) {
    // Resetting a save in flight would drop its result and leave the draft on the starter it copied.
    if (!document || save.isPending) return;
    setDraft({ ...document, layout: change(layout), base: draft?.base ?? stored });
    resetResults();
  }
  function discard() {
    setDraft(null);
    resetResults();
  }
  function submit(onSaved?: () => void) {
    if (!document) return;
    activate.reset();
    save.mutate({ ...document, layout }, {
      onSuccess: ({ preset, activationFailed }) => {
        const saved: OverlayLayoutDocument = { ...document, selection: preset.id, name: preset.name, layout: preset.layout, active: document.active && !activationFailed };
        onStored?.(saved);
        setDraft(activationFailed ? { ...saved, active: false, base: saved.layout } : null);
        if (!activationFailed) onSaved?.();
      },
    });
  }
  /** Makes the shown layout the game's active one; unsaved edits stay unsaved. */
  function use() {
    if (!document) return;
    activate.mutate(document, {
      onSuccess: () => {
        save.reset();
        setDraft((current) => current && !layoutsEqual(current.layout, current.base) ? { ...current, active: true } : null);
      },
    });
  }

  return {
    document,
    layout,
    isStarter,
    save,
    activate,
    activationFailed: save.data?.activationFailed === true,
    dirty,
    hasDraft: draft !== null,
    remoteChanged: dirty && !isStarter && draft !== null && !layoutsEqual(draft.base, stored),
    edit,
    discard,
    submit,
    use,
  };
}

export type OverlayLayoutDraft = ReturnType<typeof useOverlayLayoutDraft>;
