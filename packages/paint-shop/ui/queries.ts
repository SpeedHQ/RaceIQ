import { useMutation, useQueries, useQuery, useQueryClient, type QueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { PaintDesign, PaintDocument } from "../contracts";
import { paintShopApi } from "./rpc";

const designsKey = (carId: string) => ["paint-shop", "designs", carId];

export function useDesigns(carId: string | null) {
  return useQuery({
    queryKey: designsKey(carId ?? ""),
    queryFn: ({ signal }) => paintShopApi.listDesigns(carId!, signal),
    enabled: !!carId,
  });
}

/** Keeps the list's copy of a design current, so reopening it starts from the newest paint. */
export function storeDesign(queryClient: QueryClient, design: PaintDesign): void {
  queryClient.setQueryData<PaintDesign[]>(designsKey(design.carId), (designs) => designs?.map((known) => known.id === design.id ? design : known));
}

export function useCreateDesign() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ carId, name }: { carId: string; name: string }) => paintShopApi.createDesign(carId, name),
    onSuccess: (design) => {
      queryClient.setQueryData<PaintDesign[]>(designsKey(design.carId), (designs = []) => [design, ...designs]);
    },
  });
}

export function useDeleteDesign() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (design: PaintDesign) => paintShopApi.deleteDesign(design.id),
    onSuccess: (_, design) => {
      queryClient.setQueryData<PaintDesign[]>(designsKey(design.carId), (designs) => designs?.filter(({ id }) => id !== design.id));
    },
  });
}

const loadedImages = (results: UseQueryResult<readonly [string, ImageBitmap]>[]): ReadonlyMap<string, ImageBitmap> =>
  new Map(results.flatMap(({ data }) => data ? [data] : []));

/** The artwork of a design's image layers by asset id, as it arrives. */
export function useLayerImages({ layers }: PaintDocument): ReadonlyMap<string, ImageBitmap> {
  const assetIds = [...new Set(layers.flatMap((layer) => layer.kind === "image" ? [layer.assetId] : []))];
  return useQueries({
    queries: assetIds.map((assetId) => ({
      queryKey: ["paint-shop", "image", assetId],
      queryFn: async () => [assetId, await paintShopApi.loadImage(assetId)] as const,
      staleTime: Infinity,
    })),
    combine: loadedImages,
  });
}
