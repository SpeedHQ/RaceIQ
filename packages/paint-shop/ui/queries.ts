import { useMutation, useQueries, useQuery, useQueryClient, type QueryClient, type UseQueryResult } from "@tanstack/react-query";
import { client } from "@raceiq/client-platform/rpc/platform-client";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import type { DesignSummary, PaintDesign, PaintDocument } from "../contracts";
import type { DesignSession } from "./design-session";
import type { PaintStage } from "./painter/paint-stage";
import { PaintRequestError, paintShopApi } from "./rpc";

const GALLERY_KEY = ["paint-shop", "gallery"];
const designKey = (designId: string) => ["paint-shop", "design", designId];

interface PaintShopCar { id: string; name: string; imageModel: string | null }

export function usePaintShopCars() {
  return useQuery({
    queryKey: ["paint-shop", "cars"],
    queryFn: async () => rpcJson<PaintShopCar[]>(await client.api["ac-evo"].cars.$get()),
    staleTime: Infinity,
  });
}

export function useGallery() {
  return useQuery({ queryKey: GALLERY_KEY, queryFn: ({ signal }) => paintShopApi.gallery(signal), staleTime: 0 });
}

export const refreshGallery = (queryClient: QueryClient) => queryClient.invalidateQueries({ queryKey: GALLERY_KEY });

export function useDesign(designId: string) {
  return useQuery({ queryKey: designKey(designId), queryFn: ({ signal }) => paintShopApi.getDesign(designId, signal) });
}

/** Keeps the cached design current, so reopening it starts from the newest paint. */
export function storeDesign(queryClient: QueryClient, design: PaintDesign): void {
  queryClient.setQueryData<PaintDesign>(designKey(design.id), design);
}

export function useCreateDesign() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ carId, name }: { carId: string; name: string }) => paintShopApi.createDesign(carId, name),
    onSuccess: (design) => {
      storeDesign(queryClient, design);
      void refreshGallery(queryClient);
    },
  });
}

export function useDeleteDesign() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (designId: string) => paintShopApi.deleteDesign(designId),
    onSuccess: (_, designId) => {
      queryClient.setQueryData<DesignSummary[]>(GALLERY_KEY, (designs) => designs?.filter(({ id }) => id !== designId));
      queryClient.removeQueries({ queryKey: designKey(designId) });
    },
    onSettled: () => void refreshGallery(queryClient),
  });
}

/** Names the uploads of new image layers, which outlive the editor that started them. */
export const IMAGE_UPLOAD = ["paint-shop", "upload"];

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

/** The same artwork, once all of it has arrived. */
export async function loadLayerImages(queryClient: QueryClient, document: PaintDocument): Promise<ReadonlyMap<string, ImageBitmap>> {
  return new Map(await Promise.all(imageIds(document).map((assetId) => queryClient.ensureQueryData(imageQuery(assetId)))));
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
      const images = await loadLayerImages(queryClient, document);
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
