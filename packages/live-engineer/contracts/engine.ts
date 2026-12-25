export type LiveEngineerEngineStatus = {
  state: "installed" | "missing" | "installing" | "unsupported";
  version: string;
  source?: "configured" | "installed" | "path";
  error?: string;
};
