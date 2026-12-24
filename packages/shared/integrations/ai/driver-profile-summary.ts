import { z } from "zod";

// ─── Driver profile trend summary ──────────────────────────────────────────

/**
 * Output of the Driver Profiler agent.
 *
 * Scores, ranking and faults are deterministic. The model explains the supplied
 * overview and may suggest an action for faults listed in it.
 */
export const DriverProfileSummarySchema = z
  .object({
    headline: z.string().min(1).max(80),
    summary: z.string().min(1).max(600),
    advice: z
      .array(z.object({ faultId: z.string().min(1), action: z.string().min(1).max(240) }).strict())
      .max(3),
  })
  .strict();

const UngroundedDriverProfileSummarySchema = DriverProfileSummarySchema.omit({ advice: true });

export type DriverProfileSummary = z.infer<typeof DriverProfileSummarySchema>;
export type DriverProfileSummaryParseResult = z.ZodSafeParseResult<DriverProfileSummary>;
/** `grounded` is false for runs stored before advice existed. */
export type StoredDriverProfileSummaryParseResult =
  | { success: true; data: DriverProfileSummary; grounded: boolean }
  | { success: false; error: z.ZodError };

export function getDriverProfileSummaryJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(DriverProfileSummarySchema) as Record<string, unknown>;
}

/** JSON skeleton for embedding in the profiler prompt. */
export function renderDriverProfileSummarySchemaForPrompt(): string {
  return `{
  "headline": "short headline about the last 90 days (1-80 characters)",
  "summary": "2-3 sentences explaining the supplied evidence (1-600 characters)",
  "advice": [{ "faultId": "id copied from the supplied faults", "action": "one thing to try (1-240 characters)" }]
}`;
}

export function parseDriverProfileSummary(raw: unknown): DriverProfileSummaryParseResult {
  if (typeof raw !== "string") return DriverProfileSummarySchema.safeParse(raw);

  const fenceStripped = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/i, "");

  const firstBrace = fenceStripped.indexOf("{");
  const lastBrace = fenceStripped.lastIndexOf("}");
  const jsonSlice =
    firstBrace >= 0 && lastBrace > firstBrace ? fenceStripped.slice(firstBrace, lastBrace + 1) : fenceStripped;

  try {
    return DriverProfileSummarySchema.safeParse(JSON.parse(jsonSlice));
  } catch {
    return DriverProfileSummarySchema.safeParse(raw);
  }
}

export function parseStoredDriverProfileSummary(text: string): StoredDriverProfileSummaryParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = text;
  }
  if (typeof raw === "object" && raw !== null && !("advice" in raw)) {
    const legacy = UngroundedDriverProfileSummarySchema.safeParse(raw);
    return legacy.success ? { success: true, data: { ...legacy.data, advice: [] }, grounded: false } : { success: false, error: legacy.error };
  }
  const parsed = DriverProfileSummarySchema.safeParse(raw);
  return parsed.success ? { success: true, data: parsed.data, grounded: true } : { success: false, error: parsed.error };
}
