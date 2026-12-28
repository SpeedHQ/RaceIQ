import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import type { EngineerAskError, EngineerConversationPhase, EngineerConversationV1 } from "@raceiq/shared/racing/live/engineer-questions";
import type { ZeroArgMessageKey } from "../message-key";

export const ASK_ERRORS: Record<EngineerAskError, ZeroArgMessageKey> = {
  "no-live-session": "race_engineer_ask_error_no_session",
  "missing-provider": "race_engineer_ask_error_provider_missing",
  "provider-failed": "race_engineer_ask_error_provider_failed",
  timeout: "race_engineer_ask_error_timeout",
  cancelled: "race_engineer_ask_error_cancelled",
  "session-changed": "race_engineer_ask_error_session_changed",
};

const PHASES: Record<Exclude<EngineerConversationPhase, "failed">, ZeroArgMessageKey> = {
  idle: "race_engineer_ask_phase_done",
  checking: "race_engineer_ask_phase_checking",
  answering: "race_engineer_ask_phase_answering",
};

/** Shows the conversation exactly as the server reports it; none received yet counts as idle. */
export function EngineerConversation({ conversation, onCancel, onOpenSettings }: {
  conversation: EngineerConversationV1 | null;
  onCancel: () => void;
  onOpenSettings: () => void;
}) {
  const phase = conversation?.phase ?? "idle";
  const busy = phase === "checking" || phase === "answering";
  const error = phase === "failed" ? conversation?.error : null;
  return <div className="space-y-2">
    <div className="flex items-center justify-between gap-2">
      <p role="status" aria-live="polite" className="text-sm font-medium">{conversation?.question && phase !== "failed" ? m[PHASES[phase]]() : ""}</p>
      {busy && <Button type="button" variant="app-outline" size="app-sm" onClick={onCancel}>{m.race_engineer_ask_cancel()}</Button>}
    </div>
    {conversation?.question && <dl className="space-y-2 text-sm">
      <div>
        <dt className="text-xs text-app-text-muted">{m.race_engineer_ask_question()}</dt>
        <dd className="break-words">{conversation.question}</dd>
      </div>
      {conversation.answer && <div>
        <dt className="text-xs text-app-text-muted">{m.race_engineer_ask_answer()}</dt>
        <dd className="break-words">{conversation.answer}</dd>
      </div>}
    </dl>}
    {error && <p role="alert" className={`text-sm ${error === "cancelled" ? "text-app-text-muted" : "text-status-danger"}`}>{m[ASK_ERRORS[error]]()}</p>}
    {error === "missing-provider" && <Button type="button" variant="app-outline" size="app-sm" onClick={onOpenSettings}>{m.race_engineer_ask_open_settings()}</Button>}
  </div>;
}
