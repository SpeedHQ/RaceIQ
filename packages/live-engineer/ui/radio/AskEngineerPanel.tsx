import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { ENGINEER_QUESTION_MAX_CHARS } from "@raceiq/shared/racing/live/engineer-questions";
import { type FormEvent, useState } from "react";
import type { ZeroArgMessageKey } from "../message-key";
import { questions } from "../rpc";
import { useLiveEngineerStore } from "../store";
import { ASK_ERRORS, EngineerConversation } from "./EngineerConversation";
import { EngineerVoiceControls } from "./EngineerVoiceControls";
import type { EngineerVoice } from "./useEngineerVoice";

export function AskEngineerPanel({ voice, onOpenSettings }: { voice: EngineerVoice; onOpenSettings: () => void }) {
  const conversation = useLiveEngineerStore((state) => state.conversation);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<ZeroArgMessageKey | null>(null);
  const question = text.trim();

  const ask = async (event: FormEvent) => {
    event.preventDefault();
    if (!question || sending) return;
    setSending(true);
    setProblem(null);
    try {
      if (await questions.ask(question) === "accepted") setText((current) => current === text ? "" : current);
      else setProblem(ASK_ERRORS["no-live-session"]);
    } catch {
      setProblem("race_engineer_ask_send_failed");
    } finally {
      setSending(false);
    }
  };
  const cancel = () => {
    setProblem(null);
    questions.cancel().catch(() => setProblem("race_engineer_ask_cancel_failed"));
  };

  return <section aria-labelledby="race-engineer-ask-title" className="space-y-3 border-b border-app-border pb-4">
    <h3 id="race-engineer-ask-title" className="font-medium">{m.race_engineer_ask_title()}</h3>
    <form onSubmit={(event) => void ask(event)} className="space-y-1">
      <label htmlFor="race-engineer-question" className="block text-xs text-app-text-muted">{m.race_engineer_ask_label()}</label>
      <div className="flex items-center gap-2">
        <Input id="race-engineer-question" value={text} maxLength={ENGINEER_QUESTION_MAX_CHARS} autoComplete="off" placeholder={m.race_engineer_ask_placeholder()} onChange={(event) => setText(event.target.value)} />
        <Button type="submit" variant="app-primary" size="app-md" disabled={!question || sending}>{m.race_engineer_ask_send()}</Button>
      </div>
      {problem && <p role="alert" className="text-sm text-status-danger">{m[problem]()}</p>}
    </form>
    <EngineerConversation conversation={conversation} onCancel={cancel} onOpenSettings={onOpenSettings} />
    <EngineerVoiceControls voice={voice} />
  </section>;
}
