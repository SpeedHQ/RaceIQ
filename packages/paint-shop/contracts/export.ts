import { z } from "zod";

/** A car in the driver's garage that a livery can be made for. */
export const SavedCarSchema = z.object({
  /** The game's id for this one saved car, from its file name. */
  id: z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/),
  savedAt: z.string().describe("ISO time the game last saved the car"),
  /** Only versions without a racing design, which the game usually calls Single Colour, show external liveries. */
  takesLivery: z.boolean(),
  /** A livery folder from elsewhere that is already made for this car. */
  otherLivery: z.string().nullable(),
});
export type SavedCar = z.infer<typeof SavedCarSchema>;

/** The PNGs an export uploads, one per multipart field. */
export const EXPORT_SHEETS = { color: "EXT_Skin_C.png", roughness: "EXT_Skin_R.png", metalness: "EXT_Skin_M.png", clearcoat: "EXT_Skin_CC.png" } as const;
export type ExportSheet = keyof typeof EXPORT_SHEETS;

export interface SavedCarList { savedCars: SavedCar[] }
export interface ExportResult { folder: string }
