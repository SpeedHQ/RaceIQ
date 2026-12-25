import type { EngineerAskError, EngineerConversationPhase, EngineerConversationV1, EngineerSpeechV1 } from "@raceiq/shared/racing/live/engineer-questions";

const PHASES: readonly unknown[] = ["idle", "checking", "answering", "failed"] satisfies EngineerConversationPhase[];
const ERRORS: readonly unknown[] = [null, "no-live-session", "missing-provider", "provider-failed", "timeout", "cancelled", "session-changed"] satisfies (EngineerAskError | null)[];

const isTextOrNull = (value: unknown): boolean => value === null || typeof value === "string";

export function isEngineerConversationV1(data: object): data is EngineerConversationV1 {
  const { type, questionId, phase, question, answer, error, modelSlow } = data as Record<keyof EngineerConversationV1, unknown>;
  return type === "race-engineer-conversation" && isTextOrNull(questionId) && PHASES.includes(phase) && isTextOrNull(question)
    && typeof answer === "string" && ERRORS.includes(error) && typeof modelSlow === "boolean";
}

export function isEngineerSpeechV1(data: object): data is EngineerSpeechV1 {
  const { type, action, speechId, url } = data as Record<"type" | "action" | "speechId" | "url", unknown>;
  return type === "race-engineer-speech" && typeof speechId === "string" && (action === "stop" || (action === "play" && typeof url === "string"));
}
