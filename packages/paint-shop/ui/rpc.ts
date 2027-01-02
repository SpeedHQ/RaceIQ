import type { UIMessage } from "ai";
import { authenticatedFetch, createRpcClient } from "@raceiq/client-platform/rpc/client";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import { EXPORT_SHEETS, type ChangeResult, type DesignSummary, type ExportResult, type ExportSheet, type PaintChange, type PaintDesign, type PaintError, type SavedCarList } from "../contracts";
import type { PaintShopRoutes } from "../server";

const api = createRpcClient<PaintShopRoutes>().api["paint-shop"];

/** A request the server refused, with the contract's reason when it sent one. */
export class PaintRequestError extends Error {
  readonly status: number;
  readonly failure: Partial<PaintError>;

  constructor(status: number, failure: Partial<PaintError>) {
    super(failure.error ?? `HTTP ${status}`);
    this.status = status;
    this.failure = failure;
  }
}

/** The server reads only the header, so a damaged picture must fail here instead of leaving an invisible layer. */
async function requireReadable(file: File): Promise<void> {
  try {
    (await createImageBitmap(file)).close();
  } catch {
    throw new PaintRequestError(422, { code: "unsupported_image" });
  }
}

interface PaintResponse { ok: boolean; status: number; json(): Promise<unknown> }

async function refusal(response: PaintResponse): Promise<PaintRequestError> {
  const failure = await response.json().catch(() => ({})) as Partial<PaintError>;
  return new PaintRequestError(response.status, failure);
}

async function paintJson<T>(response: PaintResponse): Promise<T> {
  if (!response.ok) throw await refusal(response);
  return await response.json() as T;
}

/** The revision keeps the browser from showing an older picture it has cached. */
export const designPictureUrl = (designId: string, revision: number) => `/api/paint-shop/designs/${encodeURIComponent(designId)}/preview?revision=${revision}`;

const carModelUrl = (carId: string) => `/api/replay/evo-scene/car.glb?detail=full&carId=${encodeURIComponent(carId)}`;

export async function loadCarModel(carId: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const response = await authenticatedFetch(carModelUrl(carId), { signal });
  if (!response.ok) throw await refusal(response);
  return response.arrayBuffer();
}

interface LiveryExport {
  savedCarId: string;
  revision: number;
  sheets: Record<ExportSheet, Blob>;
}

export const paintShopApi = {
  gallery: async (signal?: AbortSignal) =>
    (await paintJson<{ designs: DesignSummary[] }>(await api.gallery.$get({}, { init: { signal } }))).designs,
  createDesign: async (carId: string, name: string) => paintJson<PaintDesign>(await api.designs.$post({ json: { carId, name } })),
  getDesign: async (id: string, signal?: AbortSignal) => paintJson<PaintDesign>(await api.designs[":id"].$get({ param: { id } }, { init: { signal } })),
  deleteDesign: async (id: string) => {
    const response = await api.designs[":id"].$delete({ param: { id } });
    if (!response.ok) throw await refusal(response);
  },
  changeDesign: async (id: string, baseRevision: number, change: PaintChange) =>
    paintJson<ChangeResult>(await api.designs[":id"].changes.$post({ param: { id }, json: { baseRevision, change } })),
  savePicture: async (id: string, revision: number, picture: Blob) => {
    const file = new File([picture], "preview", { type: picture.type });
    const response = await api.designs[":id"].preview.$put({ param: { id }, form: { file, revision: String(revision) } });
    if (!response.ok) throw await refusal(response);
  },
  uploadImage: async (file: File) => {
    await requireReadable(file);
    return paintJson<{ assetId: string; width: number; height: number }>(await api.assets.$post({ form: { file } }));
  },
  loadImage: async (assetId: string) => {
    const response = await api.assets[":id"].$get({ param: { id: assetId } });
    if (!response.ok) throw await refusal(response);
    return createImageBitmap(await response.blob());
  },
  savedCars: async (designId: string, signal?: AbortSignal) =>
    (await paintJson<SavedCarList>(await api.designs[":id"]["saved-cars"].$get({ param: { id: designId } }, { init: { signal } }))).savedCars,
  exportLivery: async (designId: string, { savedCarId, revision, sheets }: LiveryExport) => {
    const png = (sheet: ExportSheet) => new File([sheets[sheet]], EXPORT_SHEETS[sheet], { type: "image/png" });
    const form = {
      savedCarId, revision: String(revision),
      color: png("color"), roughness: png("roughness"), metalness: png("metalness"), clearcoat: png("clearcoat"),
    };
    return paintJson<ExportResult>(await api.designs[":id"].export.$post({ param: { id: designId }, form }));
  },
};

export const paintChatUrl = (designId: string) => `/api/paint-shop/designs/${encodeURIComponent(designId)}/chat`;

const readChat = async (designId: string) =>
  rpcJson<{ messages: UIMessage[]; answering: boolean }>(await api.designs[":id"].chat.$get({ param: { id: designId } }));

/** Whether the AI still works on a message for this design. */
export const isAnswering = async (designId: string) => (await readChat(designId)).answering;

export async function fetchPaintChat(designId: string): Promise<UIMessage[]> {
  const { messages } = await readChat(designId);
  return messages.filter((message) => message.role === "user" || message.role === "assistant");
}
