import type { ReactNode } from "react";
import { EngineerVoiceContextProvider, useEngineerVoice } from "./useEngineerVoice";

export function EngineerVoiceProvider({ children }: { children: ReactNode }) {
  return <EngineerVoiceContextProvider value={useEngineerVoice()}>{children}</EngineerVoiceContextProvider>;
}
