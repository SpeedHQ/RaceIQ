import { createContext, useContext, type ReactNode } from "react";
import type { SetupsHost } from "../contracts";

const HostContext = createContext<SetupsHost | null>(null);
export function SetupsProvider({ host, children }: { host: SetupsHost; children: ReactNode }) {
  return <HostContext.Provider value={host}>{children}</HostContext.Provider>;
}
export function useSetupsHost(): SetupsHost {
  const host = useContext(HostContext);
  if (!host) throw new Error("SetupsProvider is required");
  return host;
}
