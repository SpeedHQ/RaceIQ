import { createContext, useContext, useEffect, useState } from "react";
import { z } from "zod";
import { RacePlanBaselineSchema, type RacePlanBaseline } from "@raceiq/race-strategy-core/contracts/race-plan";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";
import type { RaceStrategyToolCall } from "../contracts";
import type { DraftChange } from "@raceiq/race-strategy-core/contracts/draft-ops";
import { useRaceStrategyHost } from "./host";

const EditResultSchema = z.object({
  ok: z.literal(true),
  editId: z.string(),
  baseRevision: z.number(),
  summary: z.string(),
  changes: z.array(z.object({ path: z.string(), from: z.unknown(), to: z.unknown() })),
  baselines: z.array(RacePlanBaselineSchema),
});
const FailureSchema = z.object({ ok: z.literal(false), message: z.string() });
const SimulationSchema = z.object({ ok: z.literal(true), label: z.string().nullable(), stops: z.number(), totalLaps: z.number() });

export type StrategistEdit = Omit<z.infer<typeof EditResultSchema>, "changes" | "baselines"> & { changes: DraftChange[]; baselines: RacePlanBaseline[] };
type EditStatus = "applied" | "stale" | "undone";

/** Planner-side operations the strategist's edit cards drive. */
export interface StrategistBridge {
  revision(): number;
  holds(changes: readonly DraftChange[], side: "from" | "to"): boolean;
  apply(edit: StrategistEdit): void;
  undo(edit: StrategistEdit): void;
}

interface StrategistContextValue {
  bridge: StrategistBridge;
  statuses: Map<string, EditStatus>;
  setStatus(editId: string, status: EditStatus): void;
}

const StrategistContext = createContext<StrategistContextValue | null>(null);

function useStrategist() {
  const value = useContext(StrategistContext);
  if (!value) throw new Error("Strategist tool cards render inside StrategistPanel");
  return value;
}

function changeLabel(path: string, m: RaceStrategyMessages) {
  const [head, index] = path.split(".");
  if (head === "stints") return index === undefined ? m.race_strategist_field_stints() : m.race_strategist_field_stint({ ordinal: Number(index) + 1 });
  if (head === "generation") return m.race_strategist_field_generation();
  if (head === "totalLaps" || head === "raceLength") return m.race_strategist_field_race_length();
  if (head === "weather") return m.race_strategist_field_weather();
  return m.race_strategist_field_notes();
}

function EditCard({ edit }: { edit: StrategistEdit }) {
  const { m, Button } = useRaceStrategyHost();
  const { bridge, statuses, setStatus } = useStrategist();
  const status = statuses.get(edit.editId);
  useEffect(() => {
    if (statuses.has(edit.editId)) return;
    if (bridge.holds(edit.changes, "to")) setStatus(edit.editId, "applied");
    else if (bridge.revision() === edit.baseRevision) {
      bridge.apply(edit);
      setStatus(edit.editId, "applied");
    } else setStatus(edit.editId, "stale");
    // Each edit resolves once, when its result first renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edit.editId]);
  const fields = [...new Set(edit.changes.map((change) => changeLabel(change.path, m)))];
  const canUndo = status === "applied" && bridge.holds(edit.changes, "to");
  return <div data-testid="strategist-edit" data-status={status ?? "pending"} className="my-2 space-y-2 rounded border border-app-border bg-app-bg p-3 text-app-subtext">
    <p className="font-medium">{edit.summary}</p>
    {fields.length > 0 && <p className="text-app-text-muted">{m.race_strategist_changed({ fields: fields.join(", ") })}</p>}
    <p className={status === "stale" ? "text-status-warning" : "text-app-text-muted"}>
      {status === "stale" ? m.race_strategist_edit_stale() : status === "undone" ? m.race_strategist_edit_undone() : m.race_strategist_edit_applied()}
    </p>
    <div className="flex gap-2">
      {status === "applied" && <Button variant="app-outline" size="app-sm" disabled={!canUndo} onClick={() => { bridge.undo(edit); setStatus(edit.editId, "undone"); }}>{m.race_strategist_undo()}</Button>}
      {(status === "stale" || status === "undone") && <Button variant="app-outline" size="app-sm" onClick={() => { bridge.apply(edit); setStatus(edit.editId, "applied"); }}>{m.race_strategist_apply_anyway()}</Button>}
    </div>
  </div>;
}

function Notice({ text, warning = false }: { text: string; warning?: boolean }) {
  return <p className={`my-1 text-app-compact ${warning ? "text-status-warning" : "text-app-text-muted"}`}>{text}</p>;
}

function StrategistToolCall({ toolName, result, status }: RaceStrategyToolCall) {
  const { m } = useRaceStrategyHost();
  if (status.type === "running" || result === undefined) return <Notice text={m.race_strategist_working()} />;
  const failure = FailureSchema.safeParse(result);
  if (failure.success) return <Notice warning text={m.race_strategist_tool_failed({ message: failure.data.message })} />;
  if (toolName === "update_plan_draft") {
    const edit = EditResultSchema.safeParse(result);
    return edit.success ? <EditCard edit={edit.data as StrategistEdit} /> : null;
  }
  if (toolName === "simulate_plan") {
    const simulation = SimulationSchema.safeParse(result);
    return simulation.success
      ? <Notice text={m.race_strategist_simulated({ stops: simulation.data.stops, laps: simulation.data.totalLaps })} />
      : null;
  }
  if (toolName === "list_stint_history") return <Notice text={m.race_strategist_history_checked()} />;
  return null;
}

export function StrategistPanel({ planId, draftId, bridge, body, keyTerms }: { planId?: string; draftId: string; bridge: StrategistBridge; body: () => Record<string, unknown>; keyTerms: string[] }) {
  const { m, StrategistChat } = useRaceStrategyHost();
  const [statuses, setStatuses] = useState(() => new Map<string, EditStatus>());
  const value: StrategistContextValue = {
    bridge,
    statuses,
    setStatus: (editId, status) => setStatuses((current) => new Map(current).set(editId, status)),
  };
  return <aside data-testid="race-strategist" aria-labelledby="race-strategist-title" className="flex min-h-[28rem] min-w-0 flex-col rounded border border-app-border bg-app-bg">
    <h2 id="race-strategist-title" className="border-b border-app-border px-4 py-3 text-app-heading font-semibold">{m.race_strategist_title()}</h2>
    <StrategistContext.Provider value={value}>
      <StrategistChat
        planId={planId}
        draftId={draftId}
        body={body}
        keyTerms={keyTerms}
        ToolCall={StrategistToolCall}
        className="min-h-0 flex-1"
        emptyState={<p className="p-4 text-app-subtext text-app-text-muted">{m.race_strategist_empty()}</p>}
      />
    </StrategistContext.Provider>
  </aside>;
}
