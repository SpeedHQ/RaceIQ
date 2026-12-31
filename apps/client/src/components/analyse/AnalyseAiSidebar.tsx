import { AiPanel } from "@raceiq/assistant-ui/ui";

interface AnalyseAiSidebarProps {
  lapId: number;
  carName: string;
  trackName: string;
  segments: { name: string }[] | null;
}

export function AnalyseAiSidebar(props: AnalyseAiSidebarProps) {
  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-app-bg px-2 pb-2">
      <AiPanel {...props} />
    </div>
  );
}
