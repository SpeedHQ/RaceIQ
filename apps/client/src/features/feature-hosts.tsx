import type { ReactNode } from "react";
import { ControlLabelsHost } from "./control-labels-host";
import { LapReplayHostProvider } from "./lap-replay-host";

/** Text for the shared controls, and the Analyse and Compare panels that lap replay shows. Mounted once by the app root and by Storybook. */
export function FeatureHostsProvider({ children }: { children: ReactNode }) {
  return (
    <ControlLabelsHost>
      <LapReplayHostProvider>{children}</LapReplayHostProvider>
    </ControlLabelsHost>
  );
}
