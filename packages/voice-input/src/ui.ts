import type { Button as BaseButton } from "@base-ui/react/button";
import type { JSXElementConstructor } from "react";

export interface VoiceInputMessages {
  ai_voice_mode: () => string;
  ai_voice_mode_auto: () => string;
  ai_voice_mode_ptt: () => string;
  ai_voice_hold_to_talk: () => string;
  ai_voice_model_size: (inputs: { size: string | number }) => string;
  ai_voice_model_installed: () => string;
  ai_voice_model_missing: () => string;
  ai_voice_model_installing: () => string;
  ai_voice_model_unsupported: () => string;
  ai_voice_install: () => string;
  ai_voice_install_retry: () => string;
  ai_voice_install_failed: (inputs: { reason: string | number }) => string;
  ai_voice_begin: () => string;
  ai_voice_status_failed: () => string;
  common_cancel: () => string;
}

/** What the using feature supplies from its own host. */
export interface VoiceInputUi {
  m: VoiceInputMessages;
  Button: JSXElementConstructor<BaseButton.Props & { variant?: "app-primary" | "app-outline"; size?: "app-sm" | "app-md" }>;
  formatBytes: (bytes: number) => string;
}
