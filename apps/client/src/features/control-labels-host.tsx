import type { ReactNode } from "react";
import { ControlLabelsProvider, type ControlLabels } from "@raceiq/client-ui/control-labels";
import { m } from "@raceiq/client-platform/messages";

const controlLabels: ControlLabels = {
  cancel: m.common_cancel,
  clear: m.label_clear,
  close: m.common_close,
  moreInfo: m.common_more_info,
  noData: m.home_insights_no_data,
  noResults: m.common_no_results,
  notePlaceholder: m.note_placeholder,
  noteTitle: m.note_title,
  save: m.common_save,
  search: m.common_search_placeholder,
};

/** Translated text for the shared controls. */
export function ControlLabelsHost({ children }: { children: ReactNode }) {
  return <ControlLabelsProvider labels={controlLabels}>{children}</ControlLabelsProvider>;
}
