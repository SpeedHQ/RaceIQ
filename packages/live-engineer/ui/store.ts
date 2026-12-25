import { create } from "zustand";

interface LiveEngineerState {
  /** Whether the backend is playing a radio line on any client. */
  speaking: boolean;
}

export const useLiveEngineerStore = create<LiveEngineerState>(() => ({ speaking: false }));
