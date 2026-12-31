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
            className="aui-thread-followup-suggestion rounded-[14px] bg-app-card-raised px-3.5 py-2 text-start text-app-detail text-app-text transition-colors hover:bg-app-selected focus-visible:outline-2 focus-visible:outline-ring"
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
