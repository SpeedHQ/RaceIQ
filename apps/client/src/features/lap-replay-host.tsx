import type { ReactNode } from "react";
import { ReplayProvider } from "@raceiq/lap-replay/ui";
import type { ReplayHost } from "@raceiq/lap-replay/contracts";
import { TimeLossPanel } from "@raceiq/session-analyse/ui";
import { AnalyseDataContent } from "@/components/analyse/AnalyseDataPanel";
import { CompareAiPanel } from "@/components/comparison/CompareAiPanel";

const host: ReplayHost = { DataContent: AnalyseDataContent, CompareAiPanel, TimeLossPanel, customPages: false };
export function LapReplayHostProvider({ children }: { children: ReactNode }) {
  return <ReplayProvider host={host}>{children}</ReplayProvider>;
}
