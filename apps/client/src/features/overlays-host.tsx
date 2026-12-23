import { installOverlaysHost } from "@raceiq/overlays/ui";
import type { OverlaysHost } from "@raceiq/overlays/contracts";
import type { FuelCalculatorBaseline } from "@raceiq/shared/racing/fuel-calculator";
import { RaceInfo } from "@/components/RaceInfo";
import { LapTimeChart } from "@/components/LapTimeChart";
import { WeatherIcon } from "@/components/analyse/WeatherWidget";
import { LiveTrackMap } from "@/components/live-track/LiveTrackMap";
import { CarDamageDiagram } from "@/components/telemetry/CarDamageDiagram";
import { WheelCard } from "@/components/telemetry/WheelCard";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ContextMenu } from "@/components/ui/DropdownMenu";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCarName } from "@/hooks/catalog-queries";
import { useConfirmExperimentRunSetup, useEndExperimentRun, useExperimentRun, useResumeExperimentRun } from "@/hooks/experiments";
import { useSessionRecap, useSessions } from "@/hooks/session-queries";
import { useSaveSettings, useSettings } from "@/hooks/settings";
import { useTrackBoundaries, useTrackName, useTrackOutline } from "@/hooks/track-queries";
import { formatLapTime } from "@/lib/format";
import { client } from "@/lib/rpc";
import { errorFromResponse } from "@/lib/rpc-error";
import { rpcJson } from "@/lib/rpc-json";
import { playCountdownTone } from "@/lib/sound";
import { m } from "@/paraglide/messages";
import { useGameId, useGameStore } from "@/stores/game";
import { useTelemetryStore } from "@/stores/telemetry";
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
