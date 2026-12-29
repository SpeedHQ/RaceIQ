import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OverlayPresetInput } from "../../contracts/presets";
import { cacheOverlayPreset, deleteOverlayPreset, overlayPresetsQuery, putOverlayPreset, refreshOverlayLayouts } from "./overlay-layout-queries";

/** The saved layouts of one game; `null` loads nothing. */
export function useOverlayPresetList(gameId: string | null) {
  return useQuery({ ...overlayPresetsQuery(gameId ?? ""), enabled: gameId !== null });
}

export function useOverlayPresetMutations(gameId: string) {
  const queryClient = useQueryClient();

  const save = useMutation({
    mutationFn: ({ id, ...input }: OverlayPresetInput & { id: string }) => putOverlayPreset(gameId, id, input),
    onSuccess: (preset) => cacheOverlayPreset(queryClient, preset),
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteOverlayPreset(gameId, id),
    onSettled: () => refreshOverlayLayouts(queryClient, gameId),
  });

  return { save, remove };
}
