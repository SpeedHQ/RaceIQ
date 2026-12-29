import type { GameId } from "@raceiq/shared/games/ids";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import { ChevronDown } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useLapCauses } from "@raceiq/client-platform/hooks/tunes";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@raceiq/client-ui/collapsible";
import { SectionStatus } from "../debrief/shared";
import { CauseTree, type PreviewChange } from "./CauseTree";
import { SYMPTOM_LABELS } from "./cause-labels";

interface CauseContext {
  lapId: number;
  gameId: GameId;
  onPreviewChange?: (change: PreviewChange) => void;
}

function LoadedCauses({ symptomId, lapId, gameId, onPreviewChange }: CauseContext & { symptomId: string }) {
  const { data, isError, refetch } = useLapCauses(lapId, true);
  const units = useUnits(gameId);
  if (!data && isError) return <SectionStatus isError onRetry={() => void refetch()} />;
  if (!data) return <p role="status" className="text-app-detail text-app-text-muted">{m.causes_loading()}</p>;
  if (!data.available) return <p className="text-app-detail text-app-text-muted">{m.causes_not_enough_telemetry()}</p>;
  const trees = data.trees.filter((tree) => tree.symptomIds.includes(symptomId));
  if (trees.length === 0) return <p className="text-app-detail text-app-text-muted">{m.causes_none()}</p>;
  return trees.map((tree) => <CauseTree key={tree.id} tree={tree} units={units} onPreviewChange={onPreviewChange} />);
}

function CausesDisclosure({ symptomId, detail, children, ...context }: CauseContext & { symptomId: string; detail: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="flex flex-wrap items-start justify-between gap-x-2">
        <div className="min-w-0 flex-1 basis-40">{children}</div>
        <CollapsibleTrigger render={<Button variant="app-ghost" size="app-sm" className="shrink-0" aria-label={`${m.causes_toggle()}: ${detail}`} />}>
          {m.causes_toggle()}
          <ChevronDown aria-hidden="true" className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent className="flex flex-col gap-2 py-1.5">
        <LoadedCauses symptomId={symptomId} {...context} />
      </CollapsibleContent>
    </Collapsible>
  );
}

/** An issue with its possible causes, loaded when opened. An issue that names no symptom shows alone. */
export function IssueCauses({ issue, lapId, gameId, onPreviewChange, children }: CauseContext & { issue: TuneIssue; children: ReactNode }) {
  if (!issue.symptomId) return children;
  return <CausesDisclosure key={`${lapId}:${issue.symptomId}`} symptomId={issue.symptomId} detail={issue.detail} lapId={lapId} gameId={gameId} onPreviewChange={onPreviewChange}>{children}</CausesDisclosure>;
}

/** Names the symptoms this game cannot show, so a short issue list does not look like a healthy car. */
export function UnmeasurableSymptoms({ lapId, issueCount, className }: { lapId: number; issueCount: number; className: string }) {
  const { data } = useLapCauses(lapId, issueCount === 0);
  if (!data?.available || data.unmeasurable.length === 0) return null;
  return <p className={`text-app-detail text-app-text-muted ${className}`}>{m.causes_unmeasurable({ symptoms: data.unmeasurable.map((kind) => SYMPTOM_LABELS[kind]()).join(", ") })}</p>;
}
