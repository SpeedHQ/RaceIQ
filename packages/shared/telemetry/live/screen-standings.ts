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
  /** Forza's lap counter; absent until the driver saves it, and then read from its default place. */
  lapRegion: NormalizedRectSchema.optional(),
  /** Forza's tire letter, with the same rule. */
  tireRegion: NormalizedRectSchema.optional(),
  /** How the Race Engineer refers to other cars in AC Evo, by name when absent; Forza's board shows no car numbers. */
  sayDriversBy: z.enum(["name", "number"]).optional(),
});
export type ScreenStandingsGameSettings = z.infer<typeof ScreenStandingsGameSettingsSchema>;
export type ScreenStandingsRegions = Omit<ScreenStandingsGameSettings, "enabled" | "sayDriversBy">;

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

/** What the letters S, M, H and W beside Forza's tires stand for. */
export type ScreenTireCompound = "soft" | "medium" | "hard" | "wet";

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
  /** AC Evo `P` box; always null for Forza. */
  inPit: z.boolean().nullable(),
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
  /** The lap counter as shown: `4/13` in a race, and in Forza practice the time left and the lap, such as `12:20 4`. */
  lapCount: OcrTextSchema.nullable(),
  /** Forza only: the letter of the fitted compound. */
  tire: OcrTextSchema.nullable(),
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
  /** The small regions are absent for a game that does not show them. */
  z.object({ state: z.literal("saved"), region: NormalizedRectSchema, lapRegion: NormalizedRectSchema.optional(), tireRegion: NormalizedRectSchema.optional() }),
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
  lapRegion?: NormalizedRect;
  tireRegion?: NormalizedRect;
  /** Changes when the board must be read at once. */
  readRequest: number;
  /** The boxes to show over the game; null closes them. The regions are the saved ones, null or absent when never chosen. */
  edit: { editId: string; gameId: ScreenStandingsGame; region: NormalizedRect | null; lapRegion?: NormalizedRect; tireRegion?: NormalizedRect; labels: ScreenStandingsEditLabels } | null;
}

/** A distance is never converted to seconds. */
export type ScreenPenalty =
  | { kind: "time"; seconds: number }
  | { kind: "drive-through" }
  | { kind: "distance"; value: number; unit: "mi" | "km" };

/** What the game does not send and the recording keeps with its frames; a null value is not known. */
export interface ScreenReading {
  totalLaps: number | null;
  tireCompound: ScreenTireCompound | null;
  /** The driver's own penalty. */
  penalty: ScreenPenalty | "none" | null;
}

export interface ScreenCar {
  position: number;
  name: string | null;
  /** Null for Forza, whose board does not show it, and when two cars share a number. */
  carNumber: string | null;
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
  /** Null for Forza, whose board does not show it. */
  inPit: boolean | null;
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
  | "off" | "needs-region" | "waiting-for-race" | "practice" | "reading" | "unreadable" | "unsupported" | "capture-failed" | "window-not-found";

export interface ScreenStandingsStatus {
  state: ScreenStandingsState;
  gameId: ScreenStandingsGame | null;
  latest: ScreenStandings | null;
}
