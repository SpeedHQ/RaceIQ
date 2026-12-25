import type { ReactNode } from "react";
import { ReplayProvider } from "@raceiq/lap-replay/ui";
import type { ReplayHost, ReplayDataProps } from "@raceiq/lap-replay/contracts";
import { Button } from "@raceiq/client-ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@raceiq/client-ui/tooltip";
import { LoadingIndicator } from "@/components/LoadingIndicator";
import { DropdownMenu } from "@raceiq/client-ui/DropdownMenu";
import { TireDiagram } from "@/components/telemetry/TireDiagram";
import { SteeringWheel } from "@/components/SteeringWheel";
import { AnalyseDataContent } from "@/components/analyse/AnalyseDataPanel";
import { CompareAiPanel } from "@/components/comparison/CompareAiPanel";
import { usePanelLayout, useSettings } from "@raceiq/client-platform/hooks/settings";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { useLocalStorage } from "@raceiq/client-platform/hooks/useLocalStorage";
import { useLapSemanticTelemetry, useCompareLineSpread } from "@raceiq/client-platform/hooks/laps";
import { useOpponentLapSemanticTelemetry } from "@raceiq/client-platform/hooks/opponents";
import { useTrackBoundaries } from "@raceiq/client-platform/hooks/track-queries";
import { usePersonalRacingLine, useLapRacingLine } from "@raceiq/client-platform/hooks/racing-line";
import { useTirePressureOptimal } from "@raceiq/client-platform/hooks/catalog-queries";
import { loadCarModelConfigs } from "@/data/car-models";
import { resolveCarModelSelection } from "@/components/wireframe/resolve-car-model";
import { syncCanvasSize } from "@raceiq/client-platform/canvas/canvas-size";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { applyFetchAuthEffects, authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { getLocale } from "@raceiq/client-platform/runtime";
import { m } from "@raceiq/client-platform/messages";

function ReplayDataContent(props: ReplayDataProps) {
  const units = useUnits(props.gameId);
  return <AnalyseDataContent {...props} units={units} />;
}
const host: ReplayHost = {
  m, Button, Tabs, TabsContent, TabsList, TabsTrigger,
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
  LoadingIndicator, TireDiagram, SteeringWheel, DataContent: ReplayDataContent, CompareAiPanel, DropdownMenu,
  useSettings, useUnits, useLocalStorage, usePanelLayout, useLapSemanticTelemetry, useOpponentLapSemanticTelemetry, useCompareLineSpread, useTrackBoundaries, useTirePressureOptimal,
  usePersonalRacingLine, useLapRacingLine,
  spectateWorker: {
    create: () => new Worker(new URL("./lap-replay-scene.worker.ts", import.meta.url), { type: "module", name: "raceiq-replay-renderer" }),
    requestScenery: authenticatedFetch,
    onAuthResponse: ({ csrfToken, unauthorized }) => applyFetchAuthEffects(csrfToken, unauthorized === true),
  },
  getLocale, formatLapTime, syncCanvasSize,
  models: { loadCarModelConfigs, resolveCarModelSelection },
};
export function LapReplayHostProvider({ children }: { children: ReactNode }) {
  return <ReplayProvider host={host}>{children}</ReplayProvider>;
}
