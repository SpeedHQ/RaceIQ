import { Link } from "@tanstack/react-router";
import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { MetricRate, PitEstimateRecord, StrategyEstimatesClearedMessage } from "@raceiq/shared/racing/live/strategy";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { getGame } from "@raceiq/shared/games/registry";
import { useClearPitEstimateHistory, usePitEstimatePage, useStrategyStints } from "./stint-strategy";
import { compoundLabel } from "@raceiq/client-platform/format/compound-label";
import { useSessions } from "@raceiq/client-platform/hooks/session-queries";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { NativeSelect } from "@raceiq/client-ui/native-select";
import { formatSessionClock, setupText, useStrategyFormat } from "./strategy-format";
import { useCatalogLabels } from "./catalog-labels";
import { supportsRaceRefueling } from "@raceiq/race-strategy-core/contracts/race-rules";
import { Disclosure } from "./Disclosure";
import { useRaceStrategySnapshot } from "./live-strategy-queries";
import { RacePlanExecutionReview } from "./RacePlanExecutionReview";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";

const wheelLabels = ["FL", "FR", "RL", "RR"] as const;

function rateSourceText(source: MetricRate["source"], m: RaceStrategyMessages) {
  if (source === "history") return m.strategy_historical_evidence();
  return source === "current-stint" ? m.strategy_current_stint() : m.strategy_unavailable();
}

function RateText({ rate, m }: { rate: MetricRate; m: RaceStrategyMessages }) {
  const { strategyRateText } = useStrategyFormat();
  return <>{strategyRateText(rate)} · {m.strategy_eligible_laps({ count: rate.eligibleLaps })} · {rateSourceText(rate.source, m)}{rate.provisional && ` · ${m.race_result_provisional()}`}</>;
}

/** Fuel-limited estimates carry no pit projection in games without race refueling. */
function fuelLimitHidden(item: PitEstimateRecord, supportsRefueling: boolean) {
  return !supportsRefueling && item.limitedBy === "fuel";
}

function pitLapText(item: PitEstimateRecord, hidden: boolean, m: RaceStrategyMessages) {
  return hidden || item.pitInLaps == null ? m.strategy_pit_lap_unavailable() : m.strategy_pit_laps({ value: item.pitInLaps.toFixed(1) });
}

function pitTimeText(item: PitEstimateRecord, hidden: boolean, m: RaceStrategyMessages) {
  const seconds = item.estimatedPitTime.sessionElapsedSeconds;
  return hidden || seconds == null ? m.strategy_pit_time_unavailable() : m.strategy_pit_time_clock({ value: formatSessionClock(seconds) });
}

function limiterText(item: PitEstimateRecord, hidden: boolean, m: RaceStrategyMessages) {
  if (hidden) return m.strategy_no_limiter();
  if (item.limitedBy === "fuel") return m.strategy_limited_fuel();
  return item.limitedBy === "tires" ? m.strategy_limited_tires() : m.strategy_no_limiter();
}

function tyreSuggestionText(suggestion: PitEstimateRecord["tyreChangeSuggestion"], m: RaceStrategyMessages) {
  if (suggestion === "consider-change") return m.strategy_consider_tires();
  return suggestion === "not-indicated" ? m.strategy_tires_not_indicated() : m.strategy_tires_unavailable();
}

function fuelSuggestionText(suggestion: PitEstimateRecord["fuelChangeSuggestion"], m: RaceStrategyMessages) {
  if (suggestion === "consider-refuel") return m.strategy_consider_fuel();
  return suggestion === "not-indicated" ? m.strategy_fuel_not_indicated() : m.strategy_fuel_unavailable();
}

function temperatureText(value: number | null, m: RaceStrategyMessages) {
  return value == null ? m.strategy_unknown() : m.strategy_temperature_c({ value });
}

function BaselineMetric({ item, metric, index, m }: { item: PitEstimateRecord; metric: "fuel" | "fl" | "fr" | "rl" | "rr"; index: number; m: RaceStrategyMessages }) {
  const { strategyRateText } = useStrategyFormat();
  const evidence = item.baseline?.evidence.filter((entry) => entry.metric === metric) ?? [];
  const rate = index === 0 ? item.baseline?.fuel : item.baseline?.tires[index - 1];
  return <p>{metric === "fuel" ? m.label_fuel() : metric.toUpperCase()} · {rate ? strategyRateText(rate) : m.strategy_unavailable()} · {m.strategy_evidence_counts({ sessions: new Set(evidence.map((entry) => entry.sessionId)).size, stints: new Set(evidence.map((entry) => entry.stintId)).size, laps: evidence.reduce((sum, entry) => sum + entry.eligibleLaps, 0) })} {evidence.map((entry) => <Link key={`${entry.sessionId}:${entry.stintId}`} className="ml-2 underline" to="/$gameid/sessions/$sessionId/analyse/debrief" params={{ gameid: getGame(item.gameId).routePrefix, sessionId: String(entry.sessionId) }} hash={`stint-${encodeURIComponent(entry.stintId)}`}>{m.strategy_evidence_link({ session: entry.sessionId, stint: entry.stintId })}</Link>)}</p>;
}

function EstimateEntry({ item, supportsRefueling, m }: { item: PitEstimateRecord; supportsRefueling: boolean; m: RaceStrategyMessages }) {
  const { strategyReasonText: reasonText, weatherText } = useStrategyFormat();
  const { carLabel, trackLabel } = useCatalogLabels(item.gameId);
  const hidden = fuelLimitHidden(item, supportsRefueling);
  const unknown = m.strategy_unknown();
  const { compatibility } = item;
  const lastObserved = item.baseline?.lastObservedAt;
  return <article data-estimate-id={item.id} className="min-w-0 break-words rounded-lg border border-app-border bg-app-surface/40 text-xs">
    <Disclosure summaryClassName="min-h-10 px-3 py-2" summary={<span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
      <time dateTime={item.observedAt} className="text-app-text-muted tabular-nums">{new Date(item.observedAt).toLocaleString()}</time>
      <span className="font-semibold text-app-text tabular-nums"><span className="sr-only"> · </span>{pitLapText(item, hidden, m)}</span>
    </span>}>
      <div className="space-y-1.5 border-t border-app-border/60 px-3 py-3 text-app-text-muted">
        <p className="text-app-text">{pitLapText(item, hidden, m)} · {pitTimeText(item, hidden, m)}</p>
        <p className="text-app-text">{limiterText(item, hidden, m)} · {tyreSuggestionText(item.tyreChangeSuggestion, m)}{supportsRefueling && <> · {fuelSuggestionText(item.fuelChangeSuggestion, m)}</>}</p>
        <p>{m.analyse_game_label()}: {getGame(item.gameId).displayName} · {m.analyse_car_label()}: {carLabel(item.carId)} · {m.analyse_track_label()}: {trackLabel(item.trackId)} · {m.cars_pi()}: {item.pi ?? "—"}</p>
        <p>{m.label_tires()}: {item.compounds.map((compound, index) => `${wheelLabels[index]} ${compound == null ? "—" : compoundLabel(compound, m)}`).join(" · ")} · {m.strategy_evidence_link({ session: item.sessionId, stint: item.stintId })}</p>
        <div className="space-y-1 border-t border-app-border/40 pt-1.5">
          <p>{m.strategy_historical_evidence()} · {m.strategy_last_observed({ time: lastObserved ? new Date(lastObserved).toLocaleString() : unknown })}</p>
          {(["fuel", "fl", "fr", "rl", "rr"] as const).map((metric, index) => <BaselineMetric key={metric} item={item} metric={metric} index={index} m={m} />)}
          {item.baseline?.limitations.map((limitation, index) => <p key={index} className="text-status-warning">{reasonText(limitation)}</p>)}
        </div>
        <div className="space-y-1 border-t border-app-border/40 pt-1.5 tabular-nums">
          <p>{m.strategy_fuel_rate()}: <RateText rate={item.fuel} m={m} /></p>
          {item.tires.map((rate, index) => <p key={index}>{wheelLabels[index]}: <RateText rate={rate} m={m} /></p>)}
        </div>
        <p className="border-t border-app-border/40 pt-1.5">{m.strategy_setup()}: {setupText(compatibility.setupKey, m)}</p>
        <p>{m.strategy_conditions()}: {weatherText(compatibility.conditions.weather)} · {temperatureText(compatibility.conditions.airTemperatureC, m)} · {temperatureText(compatibility.conditions.trackTemperatureC, m)}</p>
      </div>
    </Disclosure>
  </article>;
}

/** Falls back to the live, then newest, session when the selected one disappears from the loaded list. */
function resolveSessionId(selectedSessionId: number | null, currentSessionId: number | null, sessions: SessionMeta[], loaded: boolean) {
  const available = selectedSessionId == null || selectedSessionId === currentSessionId || sessions.some((session) => session.id === selectedSessionId);
  const fallback = currentSessionId ?? sessions[0]?.id ?? null;
  return { available, sessionId: loaded && !available ? fallback : selectedSessionId ?? fallback };
}

function uniqueDrivers(...groups: (readonly string[] | null | undefined)[]) {
  return [...new Set(groups.flatMap((group) => group ?? []))];
}

function historyDrivers(
  driverKey: string | null,
  defaultDriverKey: string | null,
  stints: readonly { driverKey: string }[] | undefined,
  estimates: readonly { driverKey: string }[] | undefined,
) {
  return uniqueDrivers(
    driverKey ? [driverKey] : null,
    defaultDriverKey ? [defaultDriverKey] : null,
    stints?.map((stint) => stint.driverKey),
    estimates?.map((estimate) => estimate.driverKey),
  );
}

function useClearedEstimates(gameId: GameId, sessionId: number | null, driverKey: string | null, onCleared: () => void) {
  useEffect(() => {
    const listener = (event: Event) => {
      const message = (event as CustomEvent<StrategyEstimatesClearedMessage>).detail;
      if (message?.type !== "strategy-estimates-cleared" || message.gameId !== gameId || message.sessionId !== sessionId) return;
      if (!driverKey || message.driverKey === driverKey) onCleared();
    };
    window.addEventListener("raceiq-strategy-estimates-cleared", listener);
    return () => window.removeEventListener("raceiq-strategy-estimates-cleared", listener);
  }, [gameId, sessionId, driverKey]);
}

function RetryAlert({ message, onRetry }: { message: string; onRetry(): void }) {
  return <p role="alert" className="flex flex-wrap items-center gap-2 text-status-danger">{message} <Button variant="app-ghost" size="app-sm" onClick={onRetry}>{m.strategy_retry()}</Button></p>;
}

const fieldLabelClass = "flex min-w-0 flex-col gap-1 text-xs text-app-text-muted";

function SessionSelect({ sessions, currentSessionId, sessionId, onSelect, m }: { sessions: SessionMeta[]; currentSessionId: number | null; sessionId: number | null; onSelect(id: number): void; m: RaceStrategyMessages }) {
  const currentListed = sessions.some((item) => item.id === currentSessionId);
  return <div className={fieldLabelClass}>
    <label className={fieldLabelClass}>{m.review_session()}
      <NativeSelect value={sessionId ?? ""} onChange={(event) => onSelect(Number(event.target.value))}>
        {currentSessionId != null && !currentListed && <option value={currentSessionId}>{m.review_session()} {currentSessionId} · {m.strategy_current_stint()}</option>}
        {sessions.map((item) => <option key={item.id} value={item.id}>{m.review_session()} {item.id} · {new Date(item.createdAt).toLocaleString()}{item.id === currentSessionId ? ` · ${m.strategy_current_stint()}` : ""}</option>)}
      </NativeSelect>
    </label>
    <span className="text-[11px]">{m.review_session()} {sessionId} · {sessionId === currentSessionId ? m.strategy_current_stint() : m.strategy_previous_sessions()}</span>
  </div>;
}

function driverLabel(driver: string, m: RaceStrategyMessages) {
  if (driver === "local-player") return m.strategy_local_player();
  return driver.startsWith("unidentified-source:") ? m.strategy_unidentified_driver() : driver;
}

function ClearConfirmDialog({ open, driver, session, onConfirm, onCancel, m }: { open: boolean; driver: string; session: number | null; onConfirm(): void; onCancel(): void; m: RaceStrategyMessages }) {
  return <Dialog open={open} onOpenChange={(next) => { if (!next) onCancel(); }}>
    <DialogContent size="lg">
      <DialogHeader>
        <DialogTitle>{m.strategy_clear()}</DialogTitle>
        <DialogDescription>{m.strategy_clear_confirm({ driver, session: String(session) })}</DialogDescription>
      </DialogHeader>
      <div className="flex justify-end gap-2">
        <Button variant="app-outline" size="app-md" onClick={onCancel}>{m.strategy_cancel()}</Button>
        <Button variant="app-primary" size="app-md" onClick={onConfirm}>{m.strategy_confirm()}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}

type EstimatePageQuery = { isLoading: boolean; isError: boolean; data?: { estimates: PitEstimateRecord[]; nextCursor: string | null }; refetch(): unknown };

function EstimateList({ query, supportsRefueling, m }: { query: EstimatePageQuery; supportsRefueling: boolean; m: RaceStrategyMessages }) {
  if (query.isLoading) return <p role="status" className="text-app-text-muted">{m.common_loading()}</p>;
  if (query.isError) return <RetryAlert message={m.strategy_history_error()} onRetry={() => void query.refetch()} />;
  const estimates = query.data?.estimates ?? [];
  if (estimates.length === 0) return <p className="rounded-lg border border-dashed border-app-border px-3 py-4 text-center text-app-text-muted">{m.strategy_history_empty()}</p>;
  return <div className="space-y-1.5">{estimates.map((item) => <EstimateEntry key={item.id} item={item} supportsRefueling={supportsRefueling} m={m} />)}</div>;
}

function HistoryActions({ cursor, nextCursor, driverKey, clearing, onLatest, onOlder, onClear, m }: {
  cursor: string | null; nextCursor: string | null | undefined; driverKey: string | null; clearing: boolean; onLatest(): void; onOlder(cursor: string): void; onClear(): void; m: RaceStrategyMessages;
}) {
  return <div className="flex flex-wrap items-center gap-2">
    {cursor && <Button variant="app-outline" size="app-sm" onClick={onLatest}>{m.strategy_recent_estimates()}</Button>}
    {nextCursor && <Button variant="app-outline" size="app-sm" onClick={() => onOlder(nextCursor)}>{m.strategy_older_estimates()}</Button>}
    {driverKey && <Button variant="app-ghost" size="app-sm" className="ml-auto text-status-danger" disabled={clearing} onClick={onClear}>{clearing ? m.strategy_clearing() : m.strategy_clear()}</Button>}
  </div>;
}

function useHistorySelection(gameId: GameId, currentSessionId: number | null, defaultDriverKey: string | null, sessions: SessionMeta[], sessionsLoaded: boolean) {
  const [selectedSessionId, setSelectedSessionId] = useState<number | null>(currentSessionId);
  const [driverKey, setDriverKey] = useState<string | null>(defaultDriverKey);
  const [cursor, setCursor] = useState<string | null>(null);
  const { available, sessionId } = resolveSessionId(selectedSessionId, currentSessionId, sessions, sessionsLoaded);
  useEffect(() => {
    setSelectedSessionId(currentSessionId);
    setCursor(null);
  }, [gameId]);
  useEffect(() => {
    setDriverKey(defaultDriverKey);
  }, [gameId, currentSessionId, defaultDriverKey]);
  useEffect(() => {
    if (sessionsLoaded && !available) setSelectedSessionId(sessionId);
  }, [sessionsLoaded, available, sessionId]);
  useEffect(() => { setCursor(null); }, [gameId, sessionId, driverKey]);
  useClearedEstimates(gameId, sessionId, driverKey, () => setCursor(null));
  return { sessionId, driverKey, cursor, setCursor, setSelectedSessionId, setDriverKey };
}

function HistoryFilters({ sessions, currentSessionId, sessionId, driverKey, allDrivers, onSelectSession, onSelectDriver, m }: {
  sessions: SessionMeta[]; currentSessionId: number | null; sessionId: number | null; driverKey: string | null; allDrivers: string[];
  onSelectSession(id: number): void; onSelectDriver(driver: string | null): void; m: RaceStrategyMessages;
}) {
  return <div className="grid min-w-0 gap-3 sm:grid-cols-2">
    <SessionSelect sessions={sessions} currentSessionId={currentSessionId} sessionId={sessionId} onSelect={onSelectSession} m={m} />
    <label className={fieldLabelClass}>{m.label_driver()}<NativeSelect value={driverKey ?? ""} onChange={(event) => onSelectDriver(event.target.value || null)}><option value="">{m.browser_all()}</option>{allDrivers.map((driver) => <option key={driver} value={driver}>{driverLabel(driver, m)}</option>)}</NativeSelect></label>
  </div>;
}

function SessionsGate({ query, empty, m, children }: { query: { isError: boolean; isLoading: boolean; refetch(): unknown }; empty: boolean; m: RaceStrategyMessages; children: ReactNode }) {
  if (query.isError) return <RetryAlert message={m.strategy_history_error()} onRetry={() => void query.refetch()} />;
  if (query.isLoading) return <p role="status" className="text-app-text-muted">{m.common_loading()}</p>;
  if (empty) return <p className="rounded-lg border border-dashed border-app-border px-3 py-4 text-center text-app-text-muted">{m.strategy_history_empty()}</p>;
  return <>{children}</>;
}

function isStaleCursorError(cursor: string | null, query: { isError: boolean; error: unknown }) {
  return cursor != null && query.isError && query.error instanceof Error && query.error.message.startsWith("400");
}

export const StrategyHistory = memo(function StrategyHistory({ gameId, currentSessionId, defaultDriverKey }: { gameId: GameId; currentSessionId: number | null; defaultDriverKey: string | null }) {
  const sessionsQuery = useSessions({ gameId });
  const sessions = useMemo(() => [...(sessionsQuery.data ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [sessionsQuery.data]);
  const { sessionId, driverKey, cursor, setCursor, setSelectedSessionId, setDriverKey } = useHistorySelection(gameId, currentSessionId, defaultDriverKey, sessions, sessionsQuery.isSuccess);
  const snapshotQuery = useRaceStrategySnapshot(gameId, sessionId);
  const snapshot = snapshotQuery.data ?? null;
  const stintsQuery = useStrategyStints(gameId, sessionId);
  const estimatesQuery = usePitEstimatePage(gameId, sessionId, driverKey, cursor);
  const clearMutation = useClearPitEstimateHistory(gameId, sessionId, driverKey);
  const staleCursor = isStaleCursorError(cursor, estimatesQuery);
  useEffect(() => {
    if (staleCursor) setCursor(null);
  }, [staleCursor]);
  const allDrivers = historyDrivers(driverKey, defaultDriverKey, stintsQuery.data?.stints, estimatesQuery.data?.estimates);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const clear = () => {
    setConfirmingClear(false);
    clearMutation.mutate(undefined, { onSuccess: () => { setCursor(null); void estimatesQuery.refetch(); } });
  };
  return <section data-testid="strategy-history" className="min-w-0 space-y-3 text-sm">
    <h3 className="text-sm font-semibold text-app-text">{m.strategy_recent_estimates()}</h3>
    <SessionsGate query={sessionsQuery} empty={sessions.length === 0 && currentSessionId == null} m={m}>
      <HistoryFilters sessions={sessions} currentSessionId={currentSessionId} sessionId={sessionId} driverKey={driverKey} allDrivers={allDrivers} m={m}
        onSelectSession={(id) => { setSelectedSessionId(id); setCursor(null); }}
        onSelectDriver={(driver) => { setDriverKey(driver); setCursor(null); }} />
      {stintsQuery.isError && <RetryAlert message={m.strategy_history_error()} onRetry={() => void stintsQuery.refetch()} />}
      {snapshot && <RacePlanExecutionReview snapshot={snapshot} plan={snapshot.plan} />}
      <EstimateList query={estimatesQuery} supportsRefueling={supportsRaceRefueling(gameId)} m={m} />
      <HistoryActions cursor={cursor} nextCursor={estimatesQuery.data?.nextCursor} driverKey={driverKey} clearing={clearMutation.isPending} onLatest={() => setCursor(null)} onOlder={setCursor} onClear={() => setConfirmingClear(true)} m={m} />
      <ClearConfirmDialog open={confirmingClear} driver={driverKey ? driverLabel(driverKey, m) : ""} session={sessionId} onConfirm={clear} onCancel={() => setConfirmingClear(false)} m={m} />
      {clearMutation.isError && <p role="alert" className="text-status-danger">{m.strategy_clear_error()}</p>}
    </SessionsGate>
  </section>;
});
