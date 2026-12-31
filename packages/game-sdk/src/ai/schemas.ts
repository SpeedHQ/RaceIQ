/** Output shapes shared by the game adapter prompts and the auto-tune pipeline. */
import { z } from "zod";
import { extractJsonObjectText } from "@raceiq/shared/integrations/ai/json-object-text";

/**
 * Render analyst output shape as a JSON skeleton for adapter prompts.
 */
export function renderAnalystSchemaForPrompt(): string {
  return `{
  "verdict": "2-3 sentences assessing overall lap quality, pace, and where the biggest time gains are.",
  "pace": [
    { "label": "Short Metric Name", "value": "specific number/stat", "assessment": "good|warning|critical", "detail": "1 sentence explanation" }
  ],
  "handling": [
    { "label": "Short Metric Name", "value": "specific number/stat", "assessment": "good|warning|critical", "detail": "1 sentence explanation" }
  ],
  "corners": [
    { "name": "corner/zone name", "issue": "what's wrong", "fix": "specific actionable fix", "severity": "minor|moderate|major" }
  ],
  "technique": [
    { "tip": "short imperative title", "detail": "explanation referencing specific data" }
  ],
  "setup": [
    { "component": "setup component", "symptom": "measured symptom", "fix": "specific actionable fix", "current": "current value", "target": "target value", "direction": "increase|decrease|adjust" }
  ],
  "actions": [
    { "id": "a1", "cornerKey": "T1", "label": "T1", "target": "solo", "path": "verdict", "span": { "start": 24, "end": 26 } }
  ]
}`;
}

// ─── Auto-tune pipeline ─────────────────────────────────────────────────────
//
// telemetryToSymptoms (deterministic) → buildTunePrompt → requestTuneIntents
// (LLM, grammar-constrained) → applyIntents (deterministic rules) →
// writeSetupFile. The LLM only picks *intents* (which knob, which way, how
// much) — never raw numbers — so the concrete setup math stays testable.

/** Which way to move a setup value. Fresh 2-value enum (no "adjust"). */
const TuneDirectionEnum = z.enum(["increase", "decrease"]);
const TuneMagnitudeEnum = z.enum(["small", "medium", "large"]);

/**
 * One high-level change the tuner wants. `component` must be one of the
 * keys the setup rule catalog knows how to apply; the
 * rules layer clamps unknown/out-of-range components to a no-op.
 */
const TuneIntentSchema = z.object({
  component: z.string(),
  direction: TuneDirectionEnum,
  magnitude: TuneMagnitudeEnum,
  reason: z.string(),
});

const TuneIntentsSchema = z.object({
  summary: z.string(),
  intents: z.array(TuneIntentSchema),
});

export type TuneDirection = z.infer<typeof TuneDirectionEnum>;
export type TuneMagnitude = z.infer<typeof TuneMagnitudeEnum>;
export type TuneIntent = z.infer<typeof TuneIntentSchema>;
export type TuneIntents = z.infer<typeof TuneIntentsSchema>;

/** JSON Schema form of `TuneIntentsSchema` for structured-output providers. */
export function getTuneIntentJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(TuneIntentsSchema) as Record<string, unknown>;
}

/**
 * Parse a raw model response (string or object) into the tune-intents schema.
 * Strips markdown fences / leading prose.
 */
export function parseTuneIntents(raw: unknown): ReturnType<typeof TuneIntentsSchema.safeParse> {
  if (typeof raw !== "string") return TuneIntentsSchema.safeParse(raw);

  try {
    return TuneIntentsSchema.safeParse(JSON.parse(extractJsonObjectText(raw)));
  } catch {
    return TuneIntentsSchema.safeParse(raw);
  }
}
