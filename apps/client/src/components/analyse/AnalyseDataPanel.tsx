import { getGame } from "@raceiq/shared/games/registry"
import type { GameId } from "@raceiq/shared/games/ids";
import { Check, Copy, Info } from "lucide-react";
import { useCallback, useState } from "react";
import type { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { AnalyseDynamicsPanel } from "./AnalyseDynamicsPanel";
import { AnalyseF1ErsPanel } from "./AnalyseF1ErsPanel";
import { MetricsPanel } from "./AnalyseMetricsPanel";
import { AnalyseSuspensionPanel } from "./AnalyseSuspensionPanel";
import { AnalyseTireWheelsPanel } from "./AnalyseTireWheelsPanel";
import { unavailableAnalyseFeatures } from "@raceiq/shared/games/metric-contracts";
import { MotecMetricInfoModal } from "@raceiq/sessions-page/ui";

interface WearRate {
  FL: number;
  FR: number;
  RL: number;
  RR: number;
}
interface Props {
  currentFrame: SemanticAnalysisFrame | null;
  packetNumber: number;
  startFuel: number | undefined;
  gameId: GameId;
  units: ReturnType<typeof useUnits>;
  wearRate: WearRate | null;
  estimatedSlipAngles?: readonly [number | null, number | null, number | null, number | null];
  angleDisclosure?: string;
}
function UnavailableFeaturesTooltip({ frame, gameId }: { frame: SemanticAnalysisFrame; gameId: GameId }) {
  const [open, setOpen] = useState(false);
  const available = new Set<string>();
  for (const [id, state] of Object.entries(frame.states)) if (state === "ok") available.add(id);
  const features = unavailableAnalyseFeatures(getGame(gameId), available);
  if (features.length === 0) return null;
  return (
    <>
      <Button
        variant="plain"
        size="content"
        type="button"
        aria-label={m.analyse_unavailable_features_aria()}
        onClick={() => setOpen(true)}
        className="text-app-text-dim outline-none focus-visible:ring-2 focus-visible:ring-app-accent"
      >
        <Info className="size-3 cursor-pointer" aria-hidden="true" />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="lg" layout="scrollable" overlayClassName="bg-app-bg/60">
          <DialogHeader>
            <DialogTitle className="text-app-heading font-semibold">{m.analyse_unavailable_title()}</DialogTitle>
          </DialogHeader>
          <ul className="space-y-3 text-app-detail text-app-text-secondary">
            {features.map(({ feature, label, missingSemanticIds }) => (
              <li key={feature}>
                <span className="font-medium">{label}</span>
                {missingSemanticIds.length > 0 && <span className="mt-0.5 block break-words font-mono text-app-caption text-app-text-muted">{m.analyse_missing_channels({ channels: missingSemanticIds.join(", ") })}</span>}
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </>
  );
}

function MotecInfoButton({ frame, gameId }: { frame: SemanticAnalysisFrame; gameId: GameId }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="plain"
        size="content"
        type="button"
        aria-label={m.analyse_motec_info_aria()}
        onClick={() => setOpen(true)}
        className="text-status-warning outline-none focus-visible:ring-2 focus-visible:ring-app-accent"
      >
        <Info className="size-3 cursor-pointer" aria-hidden="true" />
      </Button>
      {open && <MotecMetricInfoModal frame={frame} gameId={gameId} onClose={() => setOpen(false)} />}
    </>
  );
}

export function buildAnalyseClipboardJson({ frame, packetNumber }: { frame: SemanticAnalysisFrame; packetNumber: number }): string {
  return JSON.stringify({
    packetNumber,
    values: frame.values,
    states: frame.states,
    freshness: frame.freshness,
  }, null, 2);
}
export function AnalyseDataContent({ currentFrame, packetNumber, startFuel, gameId, units, wearRate, estimatedSlipAngles, angleDisclosure }: Props) {
  const [copied, setCopied] = useState(false);
  const handleCopyValues = useCallback(() => {
    if (!currentFrame) return;
    void navigator.clipboard.writeText(buildAnalyseClipboardJson({ frame: currentFrame, packetNumber }));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }, [currentFrame, packetNumber]);
  return (
    <>
        <div className="flex shrink-0 items-center justify-between px-3 pt-3 pb-1">
          <h3 className="mb-0 flex items-center gap-1 text-app-caption font-semibold text-app-text-muted uppercase tracking-wider">
            {m.analyse_metrics_at_cursor()}
            {currentFrame && (currentFrame.source === "motec" ? <MotecInfoButton frame={currentFrame} gameId={gameId} /> : <UnavailableFeaturesTooltip frame={currentFrame} gameId={gameId} />)}
          </h3>
          {currentFrame && (
            <div className="flex items-center gap-2">
              <Button type="button" onClick={handleCopyValues} title={m.analyse_copy_json_tooltip()} aria-label={m.analyse_copy_json_tooltip()} className="text-app-text-muted transition-colors hover:text-app-text">
                {copied ? <Check className="size-3.5 text-status-success" /> : <Copy className="size-3.5" />}
              </Button>
            </div>
          )}
        </div>
        <div className="p-3">
          {currentFrame && <>
              <MetricsPanel frame={currentFrame} startFuel={startFuel} gameId={gameId} />
              <div className="mt-3 mb-2 border-t border-app-border pt-2">
                <h3 className="text-app-caption font-semibold text-app-text-muted uppercase tracking-wider">{m.analyse_section_dynamics()}</h3>
              </div>
              <AnalyseDynamicsPanel frame={currentFrame} gameId={gameId} units={units} estimatedSlipAngles={estimatedSlipAngles} angleDisclosure={angleDisclosure} />
              <AnalyseTireWheelsPanel frame={currentFrame} gameId={gameId} units={units} wearRate={wearRate} />
              <AnalyseSuspensionPanel frame={currentFrame} gameId={gameId} />
              {getGame(gameId).telemetry.ers && <AnalyseF1ErsPanel frame={currentFrame} />}
          </>}
        </div>
    </>
  );
}
