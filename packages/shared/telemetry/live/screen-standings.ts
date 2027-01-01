import { z } from "zod";

export const SCREEN_STANDINGS_GAMES = ["fm-2023", "ac-evo"] as const;
export const ScreenStandingsGameSchema = z.enum(SCREEN_STANDINGS_GAMES);
export type ScreenStandingsGame = z.infer<typeof ScreenStandingsGameSchema>;

const FractionSchema = z.number().min(0).max(1);
const EDGE_TOLERANCE = 1e-6;

/** Fractions of the captured window, 0..1. */
const NormalizedRectSchema = z
  .object({ x: FractionSchema, y: FractionSchema, width: FractionSchema.positive(), height: FractionSchema.positive() })
  .refine(({ x, y, width, height }) => x + width <= 1 + EDGE_TOLERANCE && y + height <= 1 + EDGE_TOLERANCE, "The area must stay inside the window");
export type NormalizedRect = z.infer<typeof NormalizedRectSchema>;

const ScreenStandingsGameSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  /** Whole board; null until the driver chooses it. */
  region: NormalizedRectSchema.nullable().default(null),
});
export type ScreenStandingsGameSettings = z.infer<typeof ScreenStandingsGameSettingsSchema>;

export type ScreenStandingsSettings = Record<ScreenStandingsGame, ScreenStandingsGameSettings>;
export const DEFAULT_SCREEN_STANDINGS_SETTINGS: ScreenStandingsSettings = {
  "fm-2023": { enabled: false, region: null },
  "ac-evo": { enabled: false, region: null },
};
export const ScreenStandingsSettingsSchema = z.object({
  "fm-2023": ScreenStandingsGameSettingsSchema.default(DEFAULT_SCREEN_STANDINGS_SETTINGS["fm-2023"]),
  "ac-evo": ScreenStandingsGameSettingsSchema.default(DEFAULT_SCREEN_STANDINGS_SETTINGS["ac-evo"]),
});

const OcrTextSchema = z.object({ text: z.string().max(80), confidence: z.number().min(0).max(1) });
export type OcrText = z.infer<typeof OcrTextSchema>;

const ScreenRowSchema = z.object({
  position: OcrTextSchema.nullable(),
  /** Null when the cell could not be read. */
  name: OcrTextSchema.nullable(),
  gap: OcrTextSchema.nullable(),
  /** AC Evo only. */
  carNumber: OcrTextSchema.nullable(),
  /** AC Evo only; null when unclear. */
  gapColor: z.enum(["green", "red"]).nullable(),
  /** Null when the cell is empty. */
  penalty: OcrTextSchema.nullable(),
  /** Forza only. */
  pitStops: OcrTextSchema.nullable(),
  /** AC Evo purple name; null when unknown, always null for Forza. */
  offLap: z.boolean().nullable(),
  /** True for the row the game highlights as the player; null when unclear. */
  isPlayer: z.boolean().nullable(),
});
export type ScreenRow = z.infer<typeof ScreenRowSchema>;

export const ScreenStandingsReadSchema = z.object({
  version: z.literal(1),
  gameId: ScreenStandingsGameSchema,
  /** Increases by one per read and restarts at 0 with the shell. */
  sequence: z.number().int().nonnegative(),
  /** Capture age when sent, so the two clocks need not match. */
  capturedAgoMs: z.number().nonnegative(),
  /** Top to bottom. */
  rows: z.array(ScreenRowSchema).max(10),
  /** The current lap and the race length, such as `4/13`; null when the game shows none. */
  lapCount: OcrTextSchema.nullable(),
});
export type ScreenStandingsRead = z.infer<typeof ScreenStandingsReadSchema>;

export const ScreenStandingsProblemSchema = z.enum(["unsupported", "capture-failed", "window-not-found"]);
export type ScreenStandingsProblem = z.infer<typeof ScreenStandingsProblemSchema>;

const EditLabelSchema = z.string().min(1).max(300);

/** Text the desktop app draws beside the box, in the language of the dashboard. */
export const ScreenStandingsEditLabelsSchema = z.strictObject({
  help: EditLabelSchema,
  testing: EditLabelSchema,
  testEmpty: EditLabelSchema,
  testError: EditLabelSchema,
  reset: EditLabelSchema,
  cancel: EditLabelSchema,
  save: EditLabelSchema,
  saveError: EditLabelSchema,
});
export type ScreenStandingsEditLabels = z.infer<typeof ScreenStandingsEditLabelsSchema>;

export const ScreenStandingsEditRequestSchema = z.object({ gameId: ScreenStandingsGameSchema, labels: ScreenStandingsEditLabelsSchema });
export type ScreenStandingsEditRequest = z.infer<typeof ScreenStandingsEditRequestSchema>;

export const ScreenStandingsEditReportSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("open") }),
  z.object({ state: z.literal("saved"), region: NormalizedRectSchema }),
  z.object({ state: z.literal("cancelled") }),
  z.object({ state: z.literal("failed"), problem: ScreenStandingsProblemSchema.exclude(["unsupported"]) }),
]);
export type ScreenStandingsEditReport = z.infer<typeof ScreenStandingsEditReportSchema>;

/** `unsupported` means that no desktop app answered. */
export type ScreenStandingsEditStatus =
  | { state: "waiting" | "open" | "saved" | "cancelled" }
  | { state: "failed"; problem: ScreenStandingsProblem };

export const isScreenStandingsEditActive = ({ state }: ScreenStandingsEditStatus): boolean => state === "waiting" || state === "open";

export interface ScreenStandingsConfig {
  gameId: ScreenStandingsGame | null;
  capture: boolean;
  region: NormalizedRect | null;
  /** Changes when the board must be read at once. */
  readRequest: number;
  /** The box to show over the game; null closes it. `region` is the saved one, null when never chosen. */
  edit: { editId: string; gameId: ScreenStandingsGame; region: NormalizedRect | null; labels: ScreenStandingsEditLabels } | null;
}

/** A distance is never converted to seconds. */
export type ScreenPenalty =
  | { kind: "time"; seconds: number }
  | { kind: "drive-through" }
  | { kind: "distance"; value: number; unit: "mi" | "km" };

export interface ScreenCar {
  position: number;
  name: string | null;
  /** On track for AC Evo, in the race for Forza. */
  side: "ahead" | "behind";
  /** Always >= 0; null when the board shows no readable gap. */
  gapS: number | null;
  /** The board shows DNF instead of a gap. */
  didNotFinish: boolean;
  penalty: ScreenPenalty | null;
  /** Null for AC Evo, whose board does not show it. */
  pitStops: number | null;
  offLap: boolean | null;
}

export interface ScreenStandings {
  gameId: ScreenStandingsGame;
  playerPosition: number;
  playerPenalty: ScreenPenalty | null;
  playerPitStops: number | null;
  /** Accepted rows other than the player and the Forza leader row. */
  cars: ScreenCar[];
}

export type ScreenStandingsState =
  | "off" | "needs-region" | "waiting-for-race" | "reading" | "unreadable" | "unsupported" | "capture-failed" | "window-not-found";

export interface ScreenStandingsStatus {
  state: ScreenStandingsState;
  gameId: ScreenStandingsGame | null;
  latest: ScreenStandings | null;
}
