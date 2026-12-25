import { installOverlaysHost } from "@raceiq/overlays/ui";
import type { OverlaysHost } from "@raceiq/overlays/contracts";
import type { FuelCalculatorBaseline } from "@raceiq/shared/racing/fuel-calculator";
import { RaceInfo } from "@/components/RaceInfo";
import { LapTimeChart } from "@/components/LapTimeChart";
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
import { useCarName } from "@/hooks/catalog-queries";
import { useSessionRecap, useSessions } from "@/hooks/session-queries";
import { useSaveSettings, useSettings } from "@/hooks/settings";
import { useTrackBoundaries, useTrackName, useTrackOutline } from "@/hooks/track-queries";
import { formatLapTime } from "@/lib/format";
import { client } from "@/lib/rpc";
import { errorFromResponse } from "@/lib/rpc-error";
import { rpcJson } from "@/lib/rpc-json";
import { playCountdownTone } from "@/lib/sound";
import { m } from "@raceiq/client-platform/messages";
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
};

/** Binds the app services the overlay feature UI renders with; runs once from the feature host module. */
export function bindOverlaysHost(): void {
  installOverlaysHost(overlaysHost);
}
