import type { EngineerConversationV1 } from "@raceiq/shared/racing/live/engineer-questions";
import { create } from "zustand";

interface LiveEngineerState {
  /** Whether the backend is playing a radio line on any client. */
  speaking: boolean;
  conversation: EngineerConversationV1 | null;
}

export const useLiveEngineerStore = create<LiveEngineerState>(() => ({ speaking: false, conversation: null }));
