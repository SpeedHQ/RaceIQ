import { m } from "@raceiq/client-platform/messages";
import {
  normalizeLocalEndpoint,
  selectionApplies,
  type LocalModelReasoning,
  type LocalReasoningOption,
  type LocalReasoningSelection,
} from "@raceiq/shared/integrations/ai/local-reasoning";
import { useEffect, useRef, useState } from "react";
import { checkLocalReasoning } from "../rpc";
import type { LocalReasoningState } from "./ai-state";
import { localReasoningLabels } from "./LocalReasoningLevel";

type CheckOutcome = Awaited<ReturnType<typeof checkLocalReasoning>>;

export interface LocalModelList {
  models: { id: string; reasoning?: LocalModelReasoning | null }[] | undefined;
  /** Server the list came from. */
  endpoint: string | undefined;
  pending: boolean;
  failed: boolean;
}

function checkProblem(outcome: CheckOutcome | null, option: LocalReasoningOption): string {
  const name = { option: localReasoningLabels[option]() };
  if (outcome && "result" in outcome) {
    return outcome.result === "rejected"
      ? m.ai_local_reasoning_rejected({ ...name, message: outcome.message ?? "" }).trim()
      : m.ai_local_reasoning_ignored(name);
  }
  if (outcome?.code === "reasoning_not_advertised") return m.ai_local_reasoning_not_advertised(name);
  if (outcome?.code === "reasoning_not_available") return m.ai_local_reasoning_unavailable();
  return m.ai_local_reasoning_check_failed(name);
}

/** What the selector can show. Options need a fresh, error-free list from the current server. */
function readModelReasoning({ models = [], endpoint: listEndpoint, pending, failed }: LocalModelList, endpoint: string, model: string, saved: LocalReasoningOption | null) {
  const loading = pending || listEndpoint !== normalizeLocalEndpoint(endpoint);
  const isUnsettled = loading || failed;
  // Only LM Studio lists carry `reasoning`; every other server keeps the page it had.
  const isLmStudio = models.some(({ reasoning }) => reasoning !== undefined);
  if (isUnsettled) return { visible: isLmStudio || saved !== null, reasoning: null, value: null, loading, isWithdrawn: false };
  const reasoning = models.find(({ id }) => id === model)?.reasoning ?? null;
  const value = reasoning?.allowedOptions.find((option) => option === saved) ?? null;
  return { visible: isLmStudio, reasoning, value, loading, isWithdrawn: isLmStudio && saved !== value };
}

/** The thinking choice of one settings section: what its model offers, and the check before a choice is kept. */
export function useLocalReasoning({ provider, model, endpoint, list, selection, onSelect }: {
  provider: string;
  model: string;
  endpoint: string;
  list: LocalModelList;
  selection: LocalReasoningSelection | null;
  onSelect: (selection: LocalReasoningSelection | null) => void;
}): LocalReasoningState {
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const cancelCheck = () => {
    request.current?.abort();
    request.current = null;
    setChecking(false);
    setProblem(null);
  };
  useEffect(() => cancelCheck, [provider, model, endpoint]);

  const isLocal = provider === "openai-compatible" && model !== "";
  const saved = isLocal && selectionApplies(selection, endpoint, model) ? selection.option : null;
  const { visible, reasoning, value, loading, isWithdrawn } = readModelReasoning(list, endpoint, model, saved);
  useEffect(() => {
    if (isWithdrawn) onSelect(null);
  }, [isWithdrawn, onSelect]);

  const choose = async (option: LocalReasoningOption | null) => {
    cancelCheck();
    if (option === null) {
      onSelect(null);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setChecking(true);
    const outcome = await checkLocalReasoning(model, option, controller.signal).catch(() => null);
    if (controller.signal.aborted) return;
    request.current = null;
    setChecking(false);
    if (outcome && "result" in outcome && outcome.result === "applied") {
      const checked = { endpoint: outcome.endpoint, model: outcome.model, option };
      if (selectionApplies(checked, endpoint, model)) onSelect(checked);
      return;
    }
    setProblem(checkProblem(outcome, option));
  };

  return {
    visible: isLocal && visible,
    reasoning,
    value,
    loading,
    checking,
    problem,
    choose: (option) => void choose(option),
  };
}
