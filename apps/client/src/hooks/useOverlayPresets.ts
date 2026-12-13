import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OverlayLayoutV1 } from "@raceiq/shared/overlays/layout";
import type { OverlayPresetList, OverlayPresetV1 } from "@raceiq/shared/overlays/presets";
import { client } from "../lib/rpc";
import { errorFromResponse } from "../lib/rpc-error";

export const overlayPresetsQueryKey = (gameId: string) => ["overlays", "presets", gameId] as const;

export function useOverlayPresets(gameId: string) {
  const queryClient = useQueryClient();
  const headers = { "X-Game-Id": gameId };
  const invalidate = () => queryClient.invalidateQueries({ queryKey: overlayPresetsQueryKey(gameId) });

  const query = useQuery({
    queryKey: overlayPresetsQueryKey(gameId),
    retry: false,
    queryFn: async (): Promise<OverlayPresetV1[]> => {
      const res = await client.api.overlays.presets.$get({}, { headers });
      if (!res.ok) throw await errorFromResponse(res);
      return ((await res.json()) as OverlayPresetList).presets;
    },
  });

  const save = useMutation({
    mutationFn: async ({ id, name, layout }: { id: string; name: string; layout: OverlayLayoutV1 }): Promise<OverlayPresetV1> => {
      const res = await client.api.overlays.presets[":id"].$put({ param: { id }, json: { name, layout } }, { headers });
      if (!res.ok) throw await errorFromResponse(res);
      return res.json() as Promise<OverlayPresetV1>;
    },
    onSuccess: invalidate,
  });

  const remove = useMutation({
    mutationFn: async (id: string): Promise<void> => {
      const res = await client.api.overlays.presets[":id"].$delete({ param: { id } }, { headers });
      if (!res.ok) throw await errorFromResponse(res);
    },
    onSuccess: invalidate,
  });

  return { query, save, remove };
}
