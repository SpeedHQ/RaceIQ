"use client";

import { AuiIf, ThreadPrimitive, useAuiState } from "@assistant-ui/react";
import type { FC } from "react";

export const ThreadFollowupSuggestions: FC = () => {
  const suggestions = useAuiState((s) => s.thread.suggestions);
  return (
    <AuiIf condition={(s) => !s.thread.isEmpty && !s.thread.isRunning && s.thread.suggestions.length > 0}>
      <div className="aui-thread-followup-suggestions flex min-h-8 flex-wrap items-center gap-1.5">
        {suggestions.map((suggestion) => (
          <ThreadPrimitive.Suggestion
            key={suggestion.prompt}
            className="aui-thread-followup-suggestion rounded-md border border-app-border-input bg-app-surface px-2.5 py-1.5 text-start text-app-label text-app-text-secondary transition-colors hover:border-app-border-hover hover:bg-app-surface-hover hover:text-app-text focus-visible:outline-2 focus-visible:outline-ring active:translate-y-px"
            prompt={suggestion.prompt}
            method="replace"
            autoSend
          >
            {suggestion.prompt}
          </ThreadPrimitive.Suggestion>
        ))}
      </div>
    </AuiIf>
  );
};
