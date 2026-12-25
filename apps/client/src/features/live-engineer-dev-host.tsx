import type { ComponentProps, ReactNode } from "react";
import { LiveEngineerDevProvider } from "@raceiq/live-engineer/ui/dev";
import type { DevEventStream, LiveEngineerDevHost } from "@raceiq/live-engineer/contracts";
import { Button } from "@raceiq/client-ui/button";
import { Badge } from "@raceiq/client-ui/badge";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@raceiq/client-ui/card";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { AnalyseTrackMap } from "@/components/analyse/AnalyseTrackMap";
import { AnalyseDataContent } from "@/components/analyse/AnalyseDataPanel";
import { F1CarDamageSection } from "@/components/f1/F1CarDamageSection";
import { AccOpponentStandings } from "@/components/acc/AccOpponentStandings";
import { normalizeAccCompetitors, type LiveCompetitorView, type LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { devEventsStore, useDevEventsStore } from "@/stores/dev-events";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";

type Units = ReturnType<typeof useUnits>;

function useDevEventStream(): DevEventStream {
  const wanted = useDevEventsStore((state) => state.subscriptionWanted);
  const subscribed = useDevEventsStore((state) => state.subscribed);
  const paused = useDevEventsStore((state) => state.paused);
  const events = useDevEventsStore((state) => state.events);
  const queue = useDevEventsStore((state) => state.queue);
  return {
    wanted,
    subscribed,
    paused,
    events,
    queue,
    setWanted: devEventsStore.actions.setSubscriptionWanted,
    togglePause: devEventsStore.actions.togglePause,
    clear: devEventsStore.actions.clearEvents,
  };
}

const liveEngineerDevHost: LiveEngineerDevHost = {
  Button,
  Badge,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  SearchSelect,
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  AnalyseTrackMap,
  AnalyseDataContent: ({ units, ...props }: ComponentProps<LiveEngineerDevHost["AnalyseDataContent"]>) => <AnalyseDataContent {...props} units={units as Units} />,
  F1CarDamageSection: ({ damage }: ComponentProps<LiveEngineerDevHost["F1CarDamageSection"]>) => <F1CarDamageSection damage={damage as LiveTelemetryView["damage"]} />,
  AccOpponentStandings: ({ competitors, ...props }: ComponentProps<LiveEngineerDevHost["AccOpponentStandings"]>) => (
    <AccOpponentStandings {...props} competitors={competitors as readonly LiveCompetitorView[]} />
  ),
  normalizeAccCompetitors,
  useUnits,
  useDevEventStream,
  authenticatedFetch,
};

export function LiveEngineerDevHostProvider({ children }: { children: ReactNode }) {
  return <LiveEngineerDevProvider host={liveEngineerDevHost}>{children}</LiveEngineerDevProvider>;
}
