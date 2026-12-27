import { queryOptions, type QueryClient } from "@tanstack/react-query";
import type { ActiveOverlayLayout, DisplayedOverlayLayout, OverlayLayoutSelection } from "../../contracts/active-layout";
import { compareOverlayPresets, type OverlayPresetInput, type OverlayPresetV1 } from "../../contracts/presets";
import { errorFromResponse } from "@raceiq/client-platform/rpc/rpc-error";
import { client } from "../rpc";

/** Prefix of every layout query: the `overlay-layout-updated` notification refreshes all of them. */
const OVERLAY_LAYOUT_QUERY_KEY = ["overlays", "layout"] as const;
export const OVERLAY_DISPLAYED_LAYOUT_QUERY_KEY = [...OVERLAY_LAYOUT_QUERY_KEY, "displayed"] as const;
export const overlayActiveLayoutQueryKey = (gameId: string) => [...OVERLAY_LAYOUT_QUERY_KEY, "active", gameId] as const;
export const overlayPresetsQueryKey = (gameId: string) => ["overlays", "presets", gameId] as const;

const gameHeaders = (gameId: string) => ({ headers: { "X-Game-Id": gameId } });

export const displayedOverlayLayoutQuery = queryOptions({
  queryKey: OVERLAY_DISPLAYED_LAYOUT_QUERY_KEY,
  retry: false,
  queryFn: async (): Promise<DisplayedOverlayLayout> => {
    const res = await client.api.overlays["displayed-layout"].$get();
    if (!res.ok) throw await errorFromResponse(res);
    return res.json();
  },
});

export const activeOverlayLayoutQuery = (gameId: string) => queryOptions({
  queryKey: overlayActiveLayoutQueryKey(gameId),
  retry: false,
  queryFn: async (): Promise<ActiveOverlayLayout> => {
    const res = await client.api.overlays["active-layout"].$get({}, gameHeaders(gameId));
    if (!res.ok) throw await errorFromResponse(res);
    return res.json();
  },
});

export const overlayPresetsQuery = (gameId: string) => queryOptions({
  queryKey: overlayPresetsQueryKey(gameId),
  retry: false,
  queryFn: async (): Promise<OverlayPresetV1[]> => {
    const res = await client.api.overlays.presets.$get({}, gameHeaders(gameId));
    if (!res.ok) throw await errorFromResponse(res);
    return (await res.json()).presets;
  },
});

export async function putActiveOverlayLayout(gameId: string, selection: OverlayLayoutSelection): Promise<ActiveOverlayLayout> {
  const res = await client.api.overlays["active-layout"].$put({ json: { selection } }, gameHeaders(gameId));
  if (!res.ok) throw await errorFromResponse(res);
  return res.json();
}

export async function putOverlayPreset(gameId: string, id: string, input: OverlayPresetInput): Promise<OverlayPresetV1> {
  const res = await client.api.overlays.presets[":id"].$put({ param: { id }, json: input }, gameHeaders(gameId));
  if (!res.ok) throw await errorFromResponse(res);
  return res.json();
}

export async function deleteOverlayPreset(gameId: string, id: string): Promise<void> {
  const res = await client.api.overlays.presets[":id"].$delete({ param: { id } }, gameHeaders(gameId));
  if (!res.ok) throw await errorFromResponse(res);
}

export function cacheActiveOverlayLayout(queryClient: QueryClient, active: ActiveOverlayLayout): void {
  queryClient.setQueryData(overlayActiveLayoutQueryKey(active.gameId), active);
  queryClient.setQueryData<DisplayedOverlayLayout>(OVERLAY_DISPLAYED_LAYOUT_QUERY_KEY, (displayed) => displayed?.gameId === active.gameId ? active : displayed);
}

export function cacheOverlayPreset(queryClient: QueryClient, preset: OverlayPresetV1): void {
  queryClient.setQueryData<OverlayPresetV1[]>(overlayPresetsQueryKey(preset.gameId), (presets) =>
    presets && [...presets.filter((entry) => entry.id !== preset.id), preset].sort(compareOverlayPresets));
  const active = queryClient.getQueryData<ActiveOverlayLayout>(overlayActiveLayoutQueryKey(preset.gameId))
    ?? queryClient.getQueryData<DisplayedOverlayLayout>(OVERLAY_DISPLAYED_LAYOUT_QUERY_KEY);
  if (active && active.gameId !== null && active.gameId === preset.gameId && active.selection === preset.id) cacheActiveOverlayLayout(queryClient, { ...active, layout: preset.layout });
}

export async function refreshOverlayLayouts(queryClient: QueryClient, gameId: string): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: overlayPresetsQueryKey(gameId) }),
    queryClient.invalidateQueries({ queryKey: OVERLAY_LAYOUT_QUERY_KEY }),
  ]);
}
