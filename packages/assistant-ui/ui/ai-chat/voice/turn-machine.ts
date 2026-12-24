import type { VoiceChatMode } from "@raceiq/shared/platform/voice-chat/protocol";

export type VoicePhase = "off" | "loading" | "listening" | "thinking" | "speaking" | "error";

export type VoiceError =
  | "insecure"
  | "denied"
  | "no-mic"
  | "mic-lost"
  | "mic-failed"
  | "model-missing"
  | "busy"
  | "engine-failed"
  | "connection";

export interface TurnState {
  phase: VoicePhase;
  mode: VoiceChatMode;
  partial: string;
  error: VoiceError | null;
  /** The utterance in progress; `heard` is false for speech that began over a reply without interrupting it. */
  utterance: { id: number; heard: boolean } | null;
}

export type TurnEvent =
  | { type: "start"; mode: VoiceChatMode }
  | { type: "ready" }
  | { type: "speech-start"; utterance: number }
  | { type: "partial"; utterance: number; text: string }
  | { type: "final"; utterance: number; text: string }
  | { type: "interrupt" }
  | { type: "run-start" }
  | { type: "reply-audio" }
  | { type: "reply-done" }
  | { type: "fail"; error: VoiceError }
  | { type: "stop" };

export type TurnEffect = { type: "send"; text: string } | { type: "cancel" } | { type: "release" };

export const INITIAL_TURN: TurnState = { phase: "off", mode: "auto", partial: "", error: null, utterance: null };

type Transition = { state: TurnState; effects: TurnEffect[] };
type ConversationEvent = Exclude<TurnEvent, { type: "start" | "ready" | "fail" | "stop" }>;

const transition = (state: TurnState, patch: Partial<TurnState>, ...effects: TurnEffect[]): Transition => ({ state: { ...state, ...patch }, effects });

export function reduceTurn(state: TurnState, event: TurnEvent): Transition {
  if (event.type === "stop") return { state: { ...INITIAL_TURN, mode: state.mode }, effects: [{ type: "release" }] };
  if (event.type === "start") {
    if (state.phase !== "off" && state.phase !== "error") return transition(state, {});
    return { state: { ...INITIAL_TURN, mode: event.mode, phase: "loading" }, effects: [] };
  }
  if (state.phase === "off" || state.phase === "error") return transition(state, {});
  if (event.type === "fail") return transition(state, { phase: "error", error: event.error, partial: "", utterance: null }, { type: "release" });
  if (event.type === "ready") return transition(state, state.phase === "loading" ? { phase: "listening" } : {});
  if (state.phase === "loading") return transition(state, {});
  return reduceConversation(state, event);
}

function reduceConversation(state: TurnState, event: ConversationEvent): Transition {
  switch (event.type) {
    case "speech-start":
      return transition(state, { utterance: { id: event.utterance, heard: !isReplying(state) }, partial: "" });
    case "partial":
      return transition(state, isUnheard(state, event.utterance) ? {} : { partial: event.text });
    case "final":
      return finishUtterance(state, event.utterance, event.text.trim());
    case "interrupt":
      return interruptReply(state);
    case "run-start":
      return enterPhaseWhen(state, state.phase === "listening", "thinking");
    case "reply-audio":
      return enterPhaseWhen(state, state.phase === "thinking", "speaking");
    case "reply-done":
      return enterPhaseWhen(state, isReplying(state), "listening");
  }
}

function finishUtterance(state: TurnState, utterance: number, text: string): Transition {
  if (isUnheard(state, utterance) || isReplying(state) || !text) return transition(state, { utterance: null, partial: "" });
  return transition(state, { phase: "thinking", utterance: null, partial: "" }, { type: "send", text });
}

function interruptReply(state: TurnState): Transition {
  const utterance = state.utterance && { ...state.utterance, heard: true };
  if (!isReplying(state)) return transition(state, { utterance });
  return transition(state, { phase: "listening", utterance }, { type: "cancel" });
}

function enterPhaseWhen(state: TurnState, allowed: boolean, phase: VoicePhase): Transition {
  return transition(state, allowed ? { phase } : {});
}

function isReplying(state: TurnState): boolean {
  return state.phase === "thinking" || state.phase === "speaking";
}

function isUnheard(state: TurnState, utterance: number): boolean {
  return state.utterance?.id === utterance && !state.utterance.heard;
}
