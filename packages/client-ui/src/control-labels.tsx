import { createContext, useContext, type ReactNode } from "react";

/** Text the controls show on their own. Functions, so a language change reaches mounted controls. */
export type ControlLabels = Record<"cancel" | "clear" | "close" | "moreInfo" | "noData" | "noResults" | "notePlaceholder" | "noteTitle" | "save" | "search", () => string>;

const ControlLabelsContext = createContext<ControlLabels | null>(null);

export function ControlLabelsProvider({ labels, children }: { labels: ControlLabels; children: ReactNode }) {
  return <ControlLabelsContext value={labels}>{children}</ControlLabelsContext>;
}

export function useControlLabels(): ControlLabels {
  const labels = useContext(ControlLabelsContext);
  if (!labels) throw new Error("Shared controls need a ControlLabelsProvider above them");
  return labels;
}
