/**
 * Local LLM judge for numerical telemetry correctness.
 * Unlike faithfulness, this scorer never passes when fixture truth is absent.
 */
import { createScorer } from "@mastra/core/evals";

const JUDGE_BASE_URL = process.env.EVAL_JUDGE_BASE_URL ?? "http://localhost:1234/v1";
const JUDGE_MODEL = process.env.EVAL_JUDGE_MODEL ?? "google/gemma-4-e2b";
const JUDGE_API_KEY = process.env.EVAL_JUDGE_API_KEY ?? "lm-studio";

interface JudgeVerdict {
  correct: boolean;
  errors: string[];
}

const JUDGE_JSON_SCHEMA = {
  type: "json_schema",
  json_schema: {
    name: "telemetry_correctness_verdict",
    strict: true,
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        correct: { type: "boolean" },
        errors: { type: "array", items: { type: "string" } },
      },
      required: ["correct", "errors"],
    },
  },
} as const;

const SYSTEM_PROMPT =
  "You are a strict race-telemetry correctness judge. Compare ANSWER against AUTHORITATIVE TELEMETRY TRUTH and SOURCE CONTEXT. " +
  "Check every numerical telemetry value, units, named corners, lap direction, and unsupported claim. " +
  "Reject invented, contradictory, or unit-mismatched facts. General advice is acceptable only when it does not assert unsupported telemetry. " +
  "Return JSON only: correct is true only when all factual telemetry claims are supported, and errors lists concrete problems.";

function outputToText(output: unknown): string {
  if (typeof output === "string") return output;
  if (output === undefined || output === null) return "";
  try {
    return JSON.stringify(output);
  } catch {
    return "";
  }
}

async function judge(source: string, answer: string): Promise<JudgeVerdict> {
  const response = await fetch(`${JUDGE_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${JUDGE_API_KEY}` },
    body: JSON.stringify({
      model: JUDGE_MODEL,
      temperature: 0,
      response_format: JUDGE_JSON_SCHEMA,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: `AUTHORITATIVE TELEMETRY TRUTH AND SOURCE CONTEXT:\n${source}\n\nANSWER:\n${answer}` },
      ],
    }),
  });
  if (!response.ok) throw new Error(`judge request failed: ${response.status} ${response.statusText}`);
  const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error("judge response missing JSON content");
  const parsed = JSON.parse(content) as Partial<JudgeVerdict>;
  if (typeof parsed.correct !== "boolean" || !Array.isArray(parsed.errors) || parsed.errors.some((e) => typeof e !== "string")) {
    throw new Error("judge response has invalid verdict JSON");
  }
  return { correct: parsed.correct, errors: parsed.errors };
}

interface Assessment {
  failure?: string;
  verdict?: JudgeVerdict;
}

export const telemetryCorrectnessScorer = createScorer({
  id: "telemetry-correctness",
  description: "Local LLM judge: validates telemetry values, units, corners, direction, and unsupported claims against fixture truth.",
})
  .analyze(async ({ run }): Promise<Assessment> => {
    const groundTruth = run.groundTruth && typeof run.groundTruth === "object"
      ? run.groundTruth as Record<string, unknown>
      : undefined;
    const truth = groundTruth?.truth;
    const sourceContext = groundTruth?.sourceContext;
    if (truth === undefined || truth === null) return { failure: "missing groundTruth.truth" };
    if (typeof sourceContext !== "string" || !sourceContext.trim()) return { failure: "missing groundTruth.sourceContext" };
    const answer = outputToText(run.output);
    if (!answer.trim()) return { failure: "empty output" };
    return { verdict: await judge(JSON.stringify({ truth, sourceContext }), answer) };
  })
  .generateScore(({ results }) => results.analyzeStepResult.verdict?.correct ? 1 : 0)
  .generateReason(({ results, score }) => {
    const { failure, verdict } = results.analyzeStepResult;
    if (failure) return `telemetry correctness failed: ${failure}`;
    if (verdict?.errors.length) return `telemetry judge found errors: ${verdict.errors.join("; ")}`;
    return score >= 1 ? "telemetry judge: answer matches authoritative telemetry truth" : "telemetry judge rejected the answer";
  });
