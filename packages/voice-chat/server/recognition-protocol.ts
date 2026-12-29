import type { VoiceChatMode, VoiceChatServerMessage } from "@raceiq/shared/platform/voice-chat/protocol";
import type { SpeechModelPaths } from "./models";

export type RecognitionCommand =
  | { type: "check"; runtime: string }
  | { type: "unload" }
  | { type: "start"; id: number; model: SpeechModelPaths; mode: VoiceChatMode; keyTerms: string[] }
  | { type: "audio"; id: number; pcm: Uint8Array }
  | { type: "end"; id: number }
  | { type: "stop"; id: number };

export type RecognitionEvent =
  | { type: "checked"; version: string }
  | { type: "message"; id: number; message: VoiceChatServerMessage }
  | { type: "failed"; id: number; detail: string };
