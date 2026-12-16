import type { ComponentProps, ReactNode } from "react";
import { LiveEngineerDevProvider } from "@raceiq/live-engineer/ui/dev";
import type { LiveEngineerDevHost } from "@raceiq/live-engineer/contracts";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SearchSelect } from "@/components/ui/SearchSelect";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AnalyseTrackMap } from "@/components/analyse/AnalyseTrackMap";
import { AnalyseDataContent } from "@/components/analyse/AnalyseDataPanel";
import { F1CarDamageSection } from "@/components/f1/F1CarDamageSection";
import { AccOpponentStandings } from "@/components/acc/AccOpponentStandings";
import { normalizeAccCompetitors, type LiveCompetitorView, type LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { useUnits } from "@/hooks/useUnits";
import { authenticatedFetch } from "@/lib/rpc";

type Units = ReturnType<typeof useUnits>;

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
  authenticatedFetch,
};

export function LiveEngineerDevHostProvider({ children }: { children: ReactNode }) {
  return <LiveEngineerDevProvider host={liveEngineerDevHost}>{children}</LiveEngineerDevProvider>;
}
