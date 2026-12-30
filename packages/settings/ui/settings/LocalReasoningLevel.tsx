import { m } from "@raceiq/client-platform/messages";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { LOCAL_REASONING_OPTIONS, type LocalModelReasoning, type LocalReasoningOption } from "@raceiq/shared/integrations/ai/local-reasoning";
import { useEffect, useRef } from "react";
import type { LocalReasoningState } from "./ai-state";

const DEFAULT_OPTION = "model-default";

export const localReasoningLabels: Record<LocalReasoningOption, () => string> = {
  on: () => m.common_on(),
  off: () => m.common_off(),
};

interface LocalReasoningLevelProps {
  id: string;
  /** What the model offers; null leaves only the model default. */
  reasoning: LocalModelReasoning | null;
  value: LocalReasoningOption | null;
  onChange: (value: LocalReasoningOption | null) => void;
  /** The model list is not known yet. */
  loading?: boolean;
  checking?: boolean;
  problem?: string | null;
}

export function LocalReasoningLevel({ id, reasoning, value, onChange, loading = false, checking = false, problem = null }: LocalReasoningLevelProps) {
  const wasChecking = useRef(false);
  useEffect(() => {
    // Disabling the field for the check drops its focus.
    if (wasChecking.current && !checking && document.activeElement === document.body) document.getElementById(id)?.focus();
    wasChecking.current = checking;
  }, [checking, id]);

  const label = m.ai_reasoning_enabled();
  const allowed = reasoning?.allowedOptions ?? [];
  const isUnavailable = (option: LocalReasoningOption) => !reasoning?.selectable.includes(option);
  const messageId = `${id}-message`;
  const status = checking ? m.ai_local_reasoning_checking()
    : !problem && allowed.some(isUnavailable) ? m.ai_local_reasoning_unavailable() : null;
  return (
    <SettingRow id={id} htmlFor={id} label={label}>
      <div className="w-65 max-w-full space-y-1">
        <SearchSelect
          id={id}
          value={value ?? DEFAULT_OPTION}
          onChange={(selected) => {
            const option = LOCAL_REASONING_OPTIONS.find((candidate) => candidate === selected) ?? null;
            if (option !== value) onChange(option);
          }}
          options={[
            {
              value: DEFAULT_OPTION,
              label: reasoning?.default
                ? m.ai_local_reasoning_default({ option: localReasoningLabels[reasoning.default]() })
                : m.ai_chat_model_default_effort(),
            },
            ...allowed.map((option) => ({ value: option, label: localReasoningLabels[option](), disabled: isUnavailable(option) })),
          ]}
          ariaLabel={label}
          aria-describedby={status || problem ? messageId : undefined}
          disabled={loading || checking}
          clearOnOpen
        />
        {status && <p id={messageId} role="status" className="text-app-detail text-app-text-muted">{status}</p>}
        {!checking && problem && <p id={messageId} role="alert" className="text-app-detail text-status-danger">{problem}</p>}
      </div>
    </SettingRow>
  );
}

export function LocalReasoningField({ id, state: { visible, choose, ...level } }: { id: string; state: LocalReasoningState }) {
  return visible ? <LocalReasoningLevel id={id} onChange={choose} {...level} /> : null;
}
