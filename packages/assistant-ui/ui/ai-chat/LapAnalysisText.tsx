import { type TextMessagePartComponent, useMessagePartText } from "@assistant-ui/react";
import { cornerReferences } from "@raceiq/lap-replay-contracts";
import { useCornerFocusController } from "@raceiq/client-platform/stores/corner-focus";
import { useMemo } from "react";
import { AnalysisDisplay } from "../ai/analysis-display";
import { parseLapAnalysisForDisplay } from "../ai/analysis-display-data";
import { MarkdownText } from "../assistant-ui/markdown-text";
import { CornerActionMarkdown } from "./CornerActionMarkdown";

export const LapAnalysisText: TextMessagePartComponent = () => {
  const { text } = useMessagePartText();
  const { turns, target } = useCornerFocusController();
  const actions = useMemo(() => cornerReferences(text, turns, target), [text, turns, target]);
  const analysis = parseLapAnalysisForDisplay(text);

  if (analysis) return <AnalysisDisplay analysis={analysis} />;
  return actions.length > 0 ? <CornerActionMarkdown text={text} actions={actions} /> : <MarkdownText />;
};
