export const DEFAULT_MODEL_IDS = ["qwen/qwen3.5-9b"] as const;

export function modelEvalModelIds(
  requested: readonly string[],
  judgeEnabled: boolean,
  judgeModel: string,
): string[] {
  const candidates = [...new Set(requested.length ? requested : DEFAULT_MODEL_IDS)].filter((id) => !judgeEnabled || id !== judgeModel);
  if (!candidates.length) throw new Error(`Model eval needs at least one candidate model other than the correctness judge ${judgeModel}`);
  return candidates;
}
