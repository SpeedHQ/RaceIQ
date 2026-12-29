import { z } from "zod";

import { GameIdSchema } from "@raceiq/shared/games/ids";

export const CompareParamsSchema = z.object({
  id1: z.string().transform((val) => parseInt(val, 10)),
  id2: z.string().transform((val) => parseInt(val, 10)),
});

export const LapsQuerySchema = z.object({
  gameId: GameIdSchema.optional(),
  sessionId: z.coerce.number().int().positive().optional(),
}).refine((value) => value.sessionId == null || value.gameId != null, {
  message: "gameId required with sessionId",
});

export const CompareLineSpreadQuerySchema = z.object({
  gameId: GameIdSchema,
  lapIds: z.string().min(1).transform((value) => value.split(",").map(Number))
    .refine((ids) => ids.length === 2 && ids.every((id) => Number.isInteger(id) && id > 0) && new Set(ids).size === ids.length, "lapIds must contain exactly two unique positive IDs"),
});


const AlignedLapIdsSchema = z.array(z.number().int().positive()).min(1).max(20).refine((ids) => new Set(ids).size === ids.length, "Lap IDs must be unique");
export const AlignedTelemetryRequestSchema = z.union([
  z.object({ ids: AlignedLapIdsSchema, step: z.literal(1) }),
  z.object({ ids: AlignedLapIdsSchema, step: z.literal(0.1), start: z.number().finite().min(0), end: z.number().finite().gt(0) }).refine((v) => v.end > v.start, "Detail range must increase"),
]);

export const AnalyseQuerySchema = z.object({
  regenerate: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  cacheOnly: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
});

export const BulkDeleteSchema = z.object({
  ids: z.array(z.number().int()),
});

export const LapInsightBackfillSchema = z.object({
  limit: z.number().int().min(1).max(500).default(100),
  afterLapId: z.number().int().positive().optional(),
  force: z.boolean().default(false),
  gameId: GameIdSchema.optional(),
  since: z.iso.datetime().optional(),
});

export const IbtImportTokenSchema = z.object({
  token: z.string().uuid(),
});
export const OwnershipSchema = z.enum(["mine", "others"]);
export const IbtCommitSchema = IbtImportTokenSchema.extend({ ownership: OwnershipSchema });
/** Comma-separated id list in a query string → number[] (ignores junk/empties). */
const IdListSchema = z.string().optional().transform((value) => value === undefined ? undefined :
  value.split(",").map((item) => Number(item.trim())).filter((id) => Number.isInteger(id) && id > 0));

export const ExportZipQuerySchema = z.object({
  ids: IdListSchema,
  sessionIds: IdListSchema,
  opponentLap: z.string().min(1).max(512).refine((value) => new TextEncoder().encode(value).length <= 512).optional(),
  opponentRevision: z.string().min(1).max(512).refine((value) => new TextEncoder().encode(value).length <= 512).optional(),
}).refine((value) =>
  (value.opponentLap === undefined && value.opponentRevision === undefined) ||
  (value.opponentLap !== undefined && value.opponentRevision !== undefined && value.ids?.length === 1 && value.sessionIds === undefined),
{ message: "Opponent export requires both opponent reference fields, one player lap ID, and no sessionIds." });

export const ChatBodySchema = z.object({
  messages: z.array(z.any()),
  voice: z.boolean().optional(),
});

