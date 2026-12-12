import { createContext, useContext, type ReactNode } from "react";
import type { SettingsHost } from "../contracts";

const HostContext = createContext<SettingsHost | null>(null);

export function SettingsProvider({ host, children }: { host: SettingsHost; children: ReactNode }) {
  return <HostContext.Provider value={host}>{children}</HostContext.Provider>;
}

export function useSettingsHost(): SettingsHost {
  const host = useContext(HostContext);
  if (!host) throw new Error("SettingsProvider is required");
  return host;
}
