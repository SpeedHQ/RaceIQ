import { createContext } from "react";

export type DockAction =
  | { key: string; type?: "action"; label: string; disabled?: boolean; title?: string; onClick: () => void }
  | { key: string; type: "separator" };

/** When provided, the dock lists its page actions in the host's own actions menu instead of showing one of its own. */
export const DockActionsContext = createContext<((actions: readonly DockAction[]) => void) | null>(null);
