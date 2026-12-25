import type { ReactNode } from "react";
import { AssistantUiHostProvider } from "./assistant-ui-host";
import { CarsCatalogueHostProvider } from "./cars-catalogue-host";
import { ControlLabelsHost } from "./control-labels-host";
import { LiveEngineerHostProvider } from "./live-engineer-host";
import { LapReplayHostProvider } from "./lap-replay-host";
import { bindOverlaysHost } from "./overlays-host";
import { RaceStrategyHostProvider } from "./race-strategy-host";
import { SessionAnalyseHostProvider } from "./session-analyse-host";
import { SessionsPageHostProvider } from "./sessions-page-host";
import { SettingsHostProvider } from "./settings-host";
import { SetupsHostProvider } from "./setups-host";
import { TracksCatalogueHostProvider } from "./tracks-catalogue-host";

bindOverlaysHost();

/** Text for the shared controls and every feature package's host binding. Mounted once by the app root and by Storybook. */
export function FeatureHostsProvider({ children }: { children: ReactNode }) {
  return (
    <ControlLabelsHost>
    <LiveEngineerHostProvider>
    <SettingsHostProvider>
      <TracksCatalogueHostProvider>
        <CarsCatalogueHostProvider>
          <RaceStrategyHostProvider>
            <LapReplayHostProvider>
              <SetupsHostProvider>
                <SessionsPageHostProvider>
                  <SessionAnalyseHostProvider>
                    <AssistantUiHostProvider>{children}</AssistantUiHostProvider>
                  </SessionAnalyseHostProvider>
                </SessionsPageHostProvider>
              </SetupsHostProvider>
            </LapReplayHostProvider>
          </RaceStrategyHostProvider>
        </CarsCatalogueHostProvider>
      </TracksCatalogueHostProvider>
    </SettingsHostProvider>
    </LiveEngineerHostProvider>
    </ControlLabelsHost>
  );
}
