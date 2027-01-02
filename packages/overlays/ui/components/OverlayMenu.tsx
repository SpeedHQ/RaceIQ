import { useRef, useEffect, useState } from "react";
import { Pencil, X } from "lucide-react";
import { PitEstimate } from "@raceiq/race-strategy/ui";
import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { useVisibleExperimentRun } from "../hooks/useExperimentPanel";
import { experimentRunNeedsAction } from "../lib/experiment-run";
import { ExperimentPanel } from "./ExperimentPanel";
import { useOverlayData } from "../hooks/useOverlayData";
import type { CanvasRect } from "../lib/overlay-canvas";
import type { OverlayConfig } from "../lib/streaming-config";
import { OverlayNotice } from "./overlay-ui";
import { FuelCalculatorPanel } from "./widgets/FuelCalculatorWidget";
import { m } from "@raceiq/client-platform/messages";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { Button } from "@raceiq/client-ui/button";
import { PopupBounds } from "@raceiq/client-ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";

function RacePlannerTab() {
  const view = useTelemetryStore((state) => state.telemetryView);
  const pit = useTelemetryStore((state) => state.pit);
  if (!view) return <OverlayNotice>{m.overlays_menu_planner_waiting()}</OverlayNotice>;
  return (
    <div className="border-b border-app-border">
      <div>
        <PitEstimate view={view} pit={pit} />
      </div>
    </div>
  );
}

function FuelCalculatorTab({ unit }: { unit: OverlayConfig["unit"] }) {
  const data = useOverlayData({ widget: "fuel", unit });
  return <FuelCalculatorPanel data={data} unit={unit} />;
}

function cssRect(rect: CanvasRect, dpr: number) {
  return { left: rect.x / dpr, top: rect.y / dpr, width: rect.width / dpr, height: rect.height / dpr };
}

export function OverlayMenu({ rect, monitor, dpr, unit, onEdit, onClose }: { rect: CanvasRect; monitor: CanvasRect; dpr: number; unit: OverlayConfig["unit"]; onEdit: () => void; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const racePlanner = useFeatureFlag("racePlanner");
  const experimentActions = useFeatureFlag("experimentOverlayActions");
  const run = useVisibleExperimentRun();
  const experimentRun = experimentActions ? run : null;
  const [chosenTab, setChosenTab] = useState<string | null>(null);
  const tab = (chosenTab === "experiment" && !experimentRun ? null : chosenTab) ?? (experimentRunNeedsAction(experimentRun) ? "experiment" : "fuel");
  useEffect(() => {
    dialogRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="pointer-events-auto fixed inset-0 z-40 bg-overlay-scrim" onPointerDown={onClose}>
      <PopupBounds rect={cssRect(monitor, dpr)}>
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label={m.overlays_menu_title()}
          tabIndex={-1}
          onPointerDown={(event) => event.stopPropagation()}
          className="fixed flex flex-col overflow-hidden rounded-lg border border-app-border bg-app-bg text-app-text shadow-2xl outline-none"
          style={cssRect(rect, dpr)}
        >
          <Tabs value={tab} onValueChange={setChosenTab} className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-app-border px-3 py-2">
              <TabsList variant="pills">
                <TabsTrigger value="fuel" variant="pills">{m.overlays_menu_tab_fuel()}</TabsTrigger>
                {racePlanner && <TabsTrigger value="planner" variant="pills">{m.overlays_menu_tab_planner()}</TabsTrigger>}
                {experimentRun && <TabsTrigger value="experiment" variant="pills">{m.overlays_menu_tab_experiment()}</TabsTrigger>}
              </TabsList>
              <div className="flex shrink-0 items-center gap-2">
                <Button type="button" size="sm" variant="app-outline" onClick={onEdit}><Pencil />{m.overlays_shell_edit()}</Button>
                <Button type="button" size="icon-sm" variant="default" aria-label={m.overlays_menu_close()} onClick={onClose}><X /></Button>
              </div>
            </div>
            <TabsContent value="fuel" className="min-h-0 flex-1 overflow-auto p-3"><FuelCalculatorTab unit={unit} /></TabsContent>
            {racePlanner && <TabsContent value="planner" className="min-h-0 flex-1 overflow-auto p-3"><RacePlannerTab /></TabsContent>}
            {experimentRun && <TabsContent value="experiment" className="min-h-0 flex-1 overflow-auto"><ExperimentPanel run={experimentRun} variant="menu" interactive /></TabsContent>}
          </Tabs>
        </div>
      </PopupBounds>
    </div>
  );
}
