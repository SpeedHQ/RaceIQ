import type { ReactNode } from "react";
import { ReplayProvider } from "@raceiq/lap-replay/ui";
import type { ReplayHost } from "@raceiq/lap-replay/contracts";
import { AnalyseDataContent } from "@/components/analyse/AnalyseDataPanel";
import { CompareAiPanel } from "@/components/comparison/CompareAiPanel";

const host: ReplayHost = { DataContent: AnalyseDataContent, CompareAiPanel };
export function LapReplayHostProvider({ children }: { children: ReactNode }) {
  return <ReplayProvider host={host}>{children}</ReplayProvider>;
}
