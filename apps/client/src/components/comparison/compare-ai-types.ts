import type { UIMessage } from "ai";
import type { CornerAction } from "@raceiq/lap-replay-contracts";

export interface LapHeader {
  id: number;
  label: string;
  lapTime: number;
}

export interface CompareAiPanelProps {
  /** Track and car names for speech recognition. */
  keyTerms?: string[];
  lapA: LapHeader;
  lapB: LapHeader;
  panelOpen?: boolean;
  headerTarget?: HTMLDivElement | null;
  segments?: { name: string; startFrac: number; endFrac: number }[];
  onJumpToFrac?: (frac: number) => void;
}

export interface InputsSegment {
  name: string;
  type?: "corner" | "straight";
  deltaSeconds?: number;
  throttle: string;
  brake: string;
  steering: string;
  action?: string;
  severity: "minor" | "moderate" | "major";
}

export interface InputsAnalysis {
  verdict: string;
  segments: InputsSegment[];
  coaching: { tip: string; detail: string; targetLap: "A" | "B" }[];
  actions?: CornerAction[];
  /** Lap pair this analysis was fetched for. */
  pair?: { lapAId: number; lapBId: number };
}

export interface CompareAiPanelHandle {
  clearChat: () => void;
  clearAll: () => void;
}


export async function fetchCompareChatHistory(lapAId: number, lapBId: number, gen?: number): Promise<UIMessage[]> {
  const url = gen && gen > 1 ? `/api/laps/${lapAId}/compare/${lapBId}/chat?gen=${gen}` : `/api/laps/${lapAId}/compare/${lapBId}/chat`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Chat history failed (${res.status})`);
  const data = (await res.json()) as { messages?: UIMessage[] };
  return (data.messages ?? []).filter((m) => m.role === "user" || m.role === "assistant");
}
