import type { StartHost } from "@raceiq/setups/contracts";
import { useCopySetup, usePlaceTune, useSetupCandidates, useSetupFiles } from "@/hooks/setup-queries";

export const startHost: StartHost = {
  useStartSetupFiles: useSetupFiles,
  useSetupCandidates,
  usePlaceTune,
  useCopySetup,
};
