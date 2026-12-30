export const VOICE_CHAT_SAMPLE_RATE = 16000;
export const VOICE_CHAT_MAX_KEY_TERMS = 200;
export const VOICE_CHAT_MAX_UTTERANCE_MS = 60000;

export const VOICE_CHAT_MODES = ["auto", "push-to-talk"] as const;
export type VoiceChatMode = (typeof VOICE_CHAT_MODES)[number];

/** Finished speech is asked by the server itself instead of being sent by the client. */
type VoiceChatPurpose = "race-engineer";

export type VoiceChatClientMessage =
  | { type: "start"; mode: VoiceChatMode; keyTerms: string[]; purpose?: VoiceChatPurpose }
  | { type: "end" };

export type VoiceChatErrorCode = "model-missing" | "busy" | "engine-failed";

export type VoiceChatServerMessage =
  | { type: "ready" }
  | { type: "speech-start"; utterance: number }
  | { type: "partial"; utterance: number; text: string }
  | { type: "final"; utterance: number; text: string }
  /** The desktop talk key changed; the client sends audio as if its talk button had. */
  | { type: "talk"; held: boolean }
  | { type: "error"; code: VoiceChatErrorCode };

export type VoiceChatModelId = "parakeet-110m" | "parakeet-0.6b-v3";

export type VoiceChatModelStatus = {
  language: string;
  model: VoiceChatModelId;
  state: "missing" | "installing" | "installed" | "unsupported";
  error?: string;
  /** Bytes still to download for the current language; 0 once installed or when unsupported. */
  downloadBytes: number;
  /** Present while installing; `percent` covers downloading and unpacking together and never goes back. */
  progress?: { stage: "downloading" | "unpacking"; percent: number };
};
