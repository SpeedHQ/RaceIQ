import type { Meta, StoryObj } from "@storybook/react";
import { CornerTargetsPanel, GripEnvelopePanel, ReplayProvider } from "@raceiq/lap-replay/ui";
import type { ReplayHost } from "@raceiq/lap-replay/contracts";
import type { LapRacingLineComparison, PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@raceiq/client-ui/tooltip";
import { m } from "@raceiq/client-platform/messages";
import { computingLine, insufficientLine, readyLap, readyLine, segmentLabel, unavailableLine } from "./racing-line-fixtures";

function hostFor(line: PersonalRacingLine | undefined, lap: LapRacingLineComparison | undefined, isError = false): ReplayHost {
  return {
    m, Tabs, TabsContent, TabsList, TabsTrigger, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
    useUnits: () => ({ speed: (value: number) => value * 3.6, speedLabel: "km/h", distance: (value: number) => value, distanceLabel: "m", temp: (value: number) => value, tempLabel: "°C", temperatureUnit: "C" }),
    usePersonalRacingLine: () => ({ data: line, isError }),
    useLapRacingLine: () => ({ data: lap, isError }),
  } as unknown as ReplayHost;
}

function Harness({ line, lap, grip, isError }: { line: PersonalRacingLine | undefined; lap: LapRacingLineComparison | undefined; grip?: boolean; isError?: boolean }) {
  return (
    <ReplayProvider host={hostFor(line, lap, isError)}>
      <TooltipProvider>
        <div className="w-[28rem] bg-app-bg p-2">
          {grip ? <GripEnvelopePanel gameId="acc" trackId="2" carId="34" /> : <CornerTargetsPanel gameId="acc" lapId={1} trackId="2" carId="34" segmentLabel={segmentLabel} onSeekDistance={() => {}} />}
        </div>
      </TooltipProvider>
    </ReplayProvider>
  );
}

const meta: Meta = { title: "Replay/RacingLinePanel" };
export default meta;
type Story = StoryObj;

export const CornerTargetsReady: Story = { render: () => <Harness line={readyLine} lap={readyLap} /> };
export const CornerTargetsComputing: Story = { render: () => <Harness line={computingLine} lap={{ status: "computing", retryAfterMs: 1_000_000 }} /> };
export const CornerTargetsUnavailable: Story = { render: () => <Harness line={unavailableLine} lap={{ status: "unavailable", reason: "unsupported-game" }} /> };
export const GripReady: Story = { render: () => <Harness grip line={readyLine} lap={readyLap} /> };
export const GripInsufficientData: Story = { render: () => <Harness grip line={insufficientLine} lap={readyLap} /> };
export const CornerTargetsError: Story = { render: () => <Harness isError line={undefined} lap={undefined} /> };
