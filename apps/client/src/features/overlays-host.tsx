import { installOverlaysHost } from "@raceiq/overlays/ui";
import type { OverlaysHost } from "@raceiq/overlays/contracts";
import type { FuelCalculatorBaseline } from "@raceiq/shared/racing/fuel-calculator";
import { RaceInfo } from "@/components/RaceInfo";
import { LapTimeChart } from "@raceiq/client-ui/lap-time-chart";
import { WeatherIcon } from "@/components/analyse/WeatherWidget";
import { LiveTrackMap } from "@/components/live-track/LiveTrackMap";
import { CarDamageDiagram } from "@/components/telemetry/CarDamageDiagram";
import { WheelCard } from "@/components/telemetry/WheelCard";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { ContextMenu } from "@raceiq/client-ui/DropdownMenu";
import { Input } from "@raceiq/client-ui/input";
import { Switch } from "@raceiq/client-ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { useCarName } from "@raceiq/client-platform/hooks/catalog-queries";
import { useSessionRecap, useSessions } from "@raceiq/client-platform/hooks/session-queries";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { useTrackBoundaries, useTrackName, useTrackOutline } from "@raceiq/client-platform/hooks/track-queries";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { useConfirmExperimentRunSetup, useEndExperimentRun, useExperimentRun, useResumeExperimentRun } from "@/hooks/experiments";
import { client } from "@/lib/rpc";
import { errorFromResponse } from "@raceiq/client-platform/rpc/rpc-error";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import { playCountdownTone } from "@raceiq/client-platform/media/sound";
import { m } from "@raceiq/client-platform/messages";
import { useGameId, useGameStore } from "@raceiq/client-platform/stores/game";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { fakeF1SemanticFixture, fakeGapTrend, fakePit, fakeSectors, fakeSessionLaps } from "@/stories/fakeData";

const overlaysHost: OverlaysHost = {
  m, client, errorFromResponse, playTone: playCountdownTone, formatLapTime,
  fetchFuelBaseline: async (gameId) => rpcJson<FuelCalculatorBaseline>(await client.api["fuel-calculator"].$get({}, { headers: { "X-Game-Id": gameId } })),
  sampleData: { fakeF1SemanticFixture, fakeGapTrend, fakePit, fakeSectors, fakeSessionLaps },
  Button, Input, Switch, Tabs, TabsContent, TabsList, TabsTrigger,
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, ContextMenu,
  RaceInfo, CarDamageDiagram, WheelCard, LiveTrackMap, LapTimeChart, WeatherIcon,
  useTelemetryStore, useGameStore, useGameId, useSettings, useSaveSettings,
  useCarName, useTrackName, useTrackBoundaries, useTrackOutline, useSessions, useSessionRecap,
  useExperimentRun, useConfirmExperimentRunSetup, useResumeExperimentRun, useEndExperimentRun,
};

/** Binds the app services the overlay feature UI renders with; runs once from the feature host module. */
export function bindOverlaysHost(): void {
  installOverlaysHost(overlaysHost);
}
