import type { ReactNode } from "react";
import { ControlLabelsHost } from "./control-labels-host";
import { LapReplayHostProvider } from "./lap-replay-host";
import { OnlineHostProvider } from "./online-host";

/** Text for the shared controls, the Analyse and Compare panels that lap replay shows, and the app's side of RaceIQ Online. Mounted once by the app root and by Storybook. */
export function FeatureHostsProvider({ children }: { children: ReactNode }) {
  return (
    <ControlLabelsHost>
      <OnlineHostProvider>
        <LapReplayHostProvider>{children}</LapReplayHostProvider>
      </OnlineHostProvider>
    </ControlLabelsHost>
  );
}
