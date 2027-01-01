import { useMutation, useQueries, useQuery, useQueryClient, type QueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { PaintDesign, PaintDocument } from "../contracts";
import type { DesignSession } from "./design-session";
import type { PaintStage } from "./painter/paint-stage";
import { PaintRequestError, paintShopApi } from "./rpc";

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

const imageIds = ({ layers }: PaintDocument) => [...new Set(layers.flatMap((layer) => layer.kind === "image" ? [layer.assetId] : []))];

const imageQuery = (assetId: string) => ({
  queryKey: ["paint-shop", "image", assetId],
  queryFn: async () => [assetId, await paintShopApi.loadImage(assetId)] as const,
  staleTime: Infinity,
});

const loadedImages = (results: UseQueryResult<readonly [string, ImageBitmap]>[]): ReadonlyMap<string, ImageBitmap> =>
  new Map(results.flatMap(({ data }) => data ? [data] : []));

/** The artwork of a design's image layers by asset id, as it arrives. */
export function useLayerImages(document: PaintDocument): ReadonlyMap<string, ImageBitmap> {
  return useQueries({ queries: imageIds(document).map(imageQuery), combine: loadedImages });
}

const savedCarsKey = (designId: string) => ["paint-shop", "saved-cars", designId];

/** Kept only while shown, because the driver saves cars in the game meanwhile. */
export function useSavedCars(designId: string) {
  return useQuery({
    queryKey: savedCarsKey(designId),
    queryFn: ({ signal }) => paintShopApi.savedCars(designId, signal),
    gcTime: 0,
  });
}

/** Writes the design for one saved car, with every edit saved and every picture painted. */
export function useExportLivery(session: DesignSession) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ stage, savedCarId }: { stage: PaintStage; savedCarId: string }) => {
      const { id, revision, document } = await session.whenSaved();
      const images = new Map(await Promise.all(imageIds(document).map((assetId) => queryClient.ensureQueryData(imageQuery(assetId)))));
      // The chat can paint while the pictures load, and showing the older paint would undo that on the car.
      if (session.read().saved.revision !== revision) throw new PaintRequestError(409, { code: "stale_revision" });
      stage.show(document, images);
      return paintShopApi.exportLivery(id, { savedCarId, revision, sheets: await stage.exportSheets() });
    },
    onError: (error) => {
      if (!(error instanceof PaintRequestError)) return;
      if (error.failure.code === "stale_revision") session.refresh();
      if (error.failure.code === "saved_car_not_found") void queryClient.invalidateQueries({ queryKey: savedCarsKey(session.read().saved.id) });
    },
  });
}
