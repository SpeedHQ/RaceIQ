import { useId, useState } from "react";
import { Link } from "@tanstack/react-router";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import type { RacePlanSummary } from "@raceiq/shared/racing/strategy/race-plan";
import { useSessions } from "@raceiq/client-platform/hooks/session-queries";
import { m } from "@raceiq/client-platform/messages";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@raceiq/client-ui/dialog";
import { useActiveRacePlans, useRacePlanSummaries, useSetActiveRacePlan } from "./race-plans";
import { liveMessages } from "./live-messages";
import { QuickRacePlanDialog } from "./QuickRacePlanDialog";

function matchesCombo(plan: RacePlanSummary, gameId: GameId, carId: string, trackId: string, pi: number | null): boolean {
  return plan.gameId === gameId && plan.carId === carId && plan.trackId === trackId
    && (gameId !== "fm-2023" || (pi != null && plan.pi === pi));
}

type PlanSummaryWithOrigin = RacePlanSummary & { derivedFrom?: { lap: number; reason: string } | null };

export function RacePlanPicker({ gameId, carId, trackId, pi, activePlanId: activePlanIdOverride, highlightPlanId, triggerLabel, triggerClassName = "" }: {
  gameId: GameId;
  carId: string | null;
  trackId: string | null;
  pi: number | null;
  activePlanId?: string | null;
  highlightPlanId?: string;
  triggerLabel?: string;
  triggerClassName?: string;
}) {
  const lm = liveMessages(m);
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const enabled = carId != null && trackId != null;
  const summaries = useRacePlanSummaries(open && enabled ? gameId : null);
  const sessions = useSessions({ gameId });
  const active = useActiveRacePlans(activePlanIdOverride === undefined);
  const activate = useSetActiveRacePlan();

  if (!enabled) return null;

  const lastSession = (sessions.data ?? []).filter((session) => session.ownership === "mine"
    && session.gameId === gameId && session.carId === carId && session.trackId === trackId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id)[0] ?? null;
  const activePlanId = activePlanIdOverride !== undefined ? activePlanIdOverride : active.data?.plans.find((plan) => plan.gameId === gameId && plan.carId === carId && plan.trackId === trackId)?.id ?? null;
  const eligible = (summaries.data?.plans ?? []).filter((plan) => matchesCombo(plan, gameId, carId, trackId, pi));
  if (highlightPlanId) eligible.sort((a, b) => Number(b.id === highlightPlanId) - Number(a.id === highlightPlanId));
  const needle = query.trim().toLowerCase();
  const plans = needle ? eligible.filter((plan) => plan.name.toLowerCase().includes(needle)) : eligible;
  const select = (planId: string) => {
    activate.mutate({ gameId, carId, trackId, planId }, { onSuccess: () => setOpen(false) });
  };
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger render={<Button variant="outline" size="sm" className={`shrink-0 ${triggerClassName}`}>{triggerLabel ?? m.race_plan_choose()}</Button>} />
    <DialogContent size="lg" aria-labelledby={titleId}>
      <DialogHeader>
        <DialogTitle id={titleId}>{m.race_plan_choose()}</DialogTitle>
        <DialogDescription>{m.race_plan_choose_help()}</DialogDescription>
      </DialogHeader>
      <div className="min-w-0 space-y-3">
        {summaries.isPending && <p role="status" className="text-sm text-app-text-muted">{m.common_loading()}</p>}
        {summaries.isError && <p role="alert" className="text-sm text-status-danger">{m.race_plan_load_error()}</p>}
        {!summaries.isPending && !summaries.isError && eligible.length === 0 && <p role="status" className="text-sm text-app-text-muted">{m.race_plan_choose_empty()}</p>}
        {eligible.length > 0 && <AppInput type="search" aria-label={m.race_plan_filter_label()} placeholder={m.race_plan_filter_label()} value={query} onChange={(event) => setQuery(event.target.value)} className="w-full border border-app-border-input bg-app-bg text-app-detail text-app-text" />}
        {eligible.length > 0 && plans.length === 0 && <p role="status" className="rounded-xl border border-dashed border-app-border p-3 text-sm text-app-text-muted">{m.race_plan_filter_empty()}</p>}
        {plans.length > 0 && <ul className="space-y-2">
          {plans.map((plan) => {
            const inUse = plan.id === activePlanId;
            const origin = (plan as PlanSummaryWithOrigin).derivedFrom;
            const isOriginal = plan.id === highlightPlanId;
            return <li key={plan.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-app-border p-3" data-original={isOriginal ? "true" : undefined}>
              <div className="min-w-0">
                <p className="break-words text-sm font-medium">{plan.name}</p>
                <p className="text-xs text-app-text-muted tabular-nums">{m.race_plan_laps({ count: plan.totalLaps })} · {m.race_plan_stints()}: {plan.stintCount}</p>
                {isOriginal && <p data-testid="race-plan-original" className="text-xs text-status-warning">{lm.race_plan_live_original_plan()}</p>}
                {origin && <p data-testid="race-plan-created-live" className="text-xs text-app-text-muted">{lm.race_plan_created_live()} · {lm.race_plan_created_live_detail({ lap: origin.lap })}</p>}
              </div>
              <Button variant={inUse ? "app-outline" : "app-primary"} size="app-sm" disabled={activate.isPending || inUse} onClick={() => select(plan.id)}>
                {inUse ? m.race_plan_in_use() : m.race_plan_use_in_race()}
              </Button>
            </li>;
          })}
        </ul>}
        {activate.isError && <p role="alert" className="text-sm text-status-danger">{m.race_plan_choose_error()}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <QuickRacePlanDialog gameId={gameId} sessionId={lastSession?.id} carId={carId} trackId={trackId} triggerLabel={m.race_plan_generate_from_session()} triggerVariant="app-outline" />
          <Link className="inline-flex min-h-9 items-center rounded-lg border border-app-border px-3 text-sm text-app-text hover:border-app-accent hover:text-app-accent focus-visible:outline-2 focus-visible:outline-app-accent" to="/$gameid/strategy" params={{ gameid: getGame(gameId).routePrefix }}>
            {m.race_plan_manage()}
          </Link>
        </div>
      </div>
    </DialogContent>
  </Dialog>;
}
