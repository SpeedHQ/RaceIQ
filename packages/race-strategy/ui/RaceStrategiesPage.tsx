import { Link } from "@tanstack/react-router";
import { getGame } from "@raceiq/shared/games/registry";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { GameId } from "@raceiq/shared/games/ids";
import { estimateRaceLaps, RacePlanGenerationEvidenceResponseSchema, RacePlanGenerationSchema, type RacePlan, type RacePlanBaseline, type RacePlanGeneration, type RacePlanInput, type RacePlanWeather } from "@raceiq/shared/racing/live/race-plan";
import { generateRacePlanStints } from "../contracts/generate-race-plan";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { useRaceStrategyHost } from "./host";
import { useActiveRacePlans, useDeleteRacePlan, useRacePlans, useRecalculateRacePlan, useSetActiveRacePlan } from "./race-plans";
import { RaceStrategyPlanner } from "./RaceStrategyPlanner";
import { aggregateRacePlanEvidence } from "@raceiq/shared/racing/live/race-plan-evidence";
import { supportsRaceRefueling } from "../contracts/race-rules";
import { useStrategyFormat } from "./strategy-format";
import type { RaceStrategyMessages } from "../contracts";
import type { TireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";

const fieldClass = "mt-1 w-full bg-app-surface-alt text-app-detail";

function ResourceFields({ gameId, fractional, energy, capacity, reserve, energyReserve, onCapacity, onReserve, onEnergyReserve, disabled }: {
  gameId: GameId; fractional: boolean; energy: boolean; capacity: string; reserve: string; energyReserve: string;
  onCapacity(value: string): void; onReserve(value: string): void; onEnergyReserve(value: string): void; disabled?: boolean;
}) {
  const { m, Input } = useRaceStrategyHost();
  return <>
    <label className="min-w-0 text-app-detail">{supportsRaceRefueling(gameId) ? m.race_plan_capacity() : m.race_plan_start_fuel()} ({fractional ? "%" : "L"})<Input required className={fieldClass} type="number" min={0.001} max={fractional ? 100 : undefined} step="any" value={capacity} disabled={disabled} onChange={(event) => onCapacity(event.target.value)} /></label>
    <label className="min-w-0 text-app-detail">{supportsRaceRefueling(gameId) ? m.race_plan_reserve() : m.race_plan_finish_reserve()} ({fractional ? "%" : "L"})<Input required className={fieldClass} type="number" min={0} max={fractional ? 100 : undefined} step="any" value={reserve} disabled={disabled} onChange={(event) => onReserve(event.target.value)} /></label>
    {energy && <label className="min-w-0 text-app-detail">{m.race_plan_energy_reserve()} (%)<Input required className={fieldClass} type="number" min={0} max={99.99} step="any" value={energyReserve} disabled={disabled} onChange={(event) => onEnergyReserve(event.target.value)} /></label>}
  </>;
}

function parseConstraints(fractional: boolean, capacity: string, reserve: string, energyReserve: string): RacePlanGeneration | null {
  if (!capacity.trim() || !reserve.trim() || !energyReserve.trim()) return null;
  const factor = fractional ? 100 : 1;
  const parsed = RacePlanGenerationSchema.safeParse({ fuelCapacity: Number(capacity) / factor, fuelReserve: Number(reserve) / factor, energyReserveFraction: Number(energyReserve) / 100 });
  return parsed.success && (!fractional || parsed.data.fuelCapacity <= 1) ? parsed.data : null;
}

function useGeneratorCatalog(gameId: GameId) {
  const { useSessions, useTracksForGame, useCarsForGame } = useRaceStrategyHost();
  const sessions = useSessions({ allGames: true });
  const trackCatalog = useTracksForGame(gameId);
  const carCatalog = useCarsForGame(gameId);
  const ownSessions = (sessions.data ?? []).filter((session) => session.gameId === gameId && session.ownership === "mine")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
  const tracks = [...new Set([...(trackCatalog.data ?? []).map(({ id }) => id), ...ownSessions.map((session) => session.trackId)])];
  const cars = [...new Set([...(carCatalog.data ?? []).map(({ id }) => id), ...ownSessions.map((session) => session.carId)])];
  const game = getGame(gameId);
  const trackName = (id: string) => {
    const track = trackCatalog.data?.find((candidate) => candidate.id === id);
    return track ? `${track.name}${track.variant ? ` · ${track.variant}` : ""}` : game.getTrackName(id);
  };
  const carName = (id: string) => carCatalog.data?.find((car) => car.id === id)?.name ?? game.getCarName(id);
  return {
    sessions, trackCatalog, carCatalog, latest: ownSessions[0], tracks, cars,
    trackLabel: disambiguatedLabel(tracks.map(trackName), trackName),
    carLabel: disambiguatedLabel(cars.map(carName), carName),
  };
}

/** Appends the id when another option shares the same display name. */
function disambiguatedLabel(names: readonly string[], nameOf: (id: string) => string) {
  return (id: string) => {
    const name = nameOf(id);
    if (name === id) return id;
    return names.filter((candidate) => candidate === name).length > 1 ? `${name} (${id})` : name;
  };
}

function RetryAlert({ when, message, onRetry }: { when: boolean; message: string; onRetry(): void }) {
  const { m, Button } = useRaceStrategyHost();
  if (!when) return null;
  return <p role="alert">{message} <Button variant="app-ghost" onClick={onRetry}>{m.strategy_retry()}</Button></p>;
}

function GenerationEvidence({ gameId, source }: { gameId: GameId; source: RacePlanBaseline }) {
  const { m } = useRaceStrategyHost();
  const { strategyRateText } = useStrategyFormat();
  const energy = source.virtualEnergy?.value;
  return <div className="text-app-detail text-app-text-muted" data-testid="generation-evidence">
    <p>{source.carId} / {source.trackId} · {m.race_plan_sources_count({ count: new Set(source.sources.map((item) => item.sessionId)).size })}</p>
    <p>{m.strategy_completed_laps({ count: source.sources.reduce((total, item) => total + item.completedLaps, 0) })}</p>
    <p>{m.strategy_fuel_rate()} · {strategyRateText(source.fuel)} · {m.strategy_eligible_laps({ count: source.fuel.eligibleLaps })}</p>
    {source.tires.map((rate, index) => <p key={index}>{["FL", "FR", "RL", "RR"][index]} · {strategyRateText(rate)} · {m.strategy_eligible_laps({ count: rate.eligibleLaps })} · {source.compounds[index] ?? m.strategy_unavailable()}</p>)}
    {gameId === "lmu" && <p>{m.race_plan_energy_rate({ value: energy == null ? m.strategy_unavailable() : (energy * 100).toFixed(2) })}</p>}
    <ul aria-label={m.race_plan_sources_label()}>{source.sources.map((item) => <li key={`${item.sessionId}:${item.id}`}><Link className="underline" to="/$gameid/sessions/$sessionId/analyse" params={{ gameid: getGame(gameId).routePrefix, sessionId: String(item.sessionId) }} hash={`stint-${encodeURIComponent(item.id)}`}>{m.review_session()} {item.sessionId} · {new Date(item.endedAt ?? item.startedAt).toLocaleDateString()} · {m.strategy_eligible_laps({ count: item.fuel.eligibleLaps })}</Link></li>)}</ul>
  </div>;
}

function WeatherNote({ weather, source }: { weather: RacePlanWeather; source: RacePlanBaseline | null }) {
  const { m } = useRaceStrategyHost();
  if (weather !== "any" || !source) return null;
  if (source.weather === "unknown") return <p role="status">{m.race_plan_weather_unknown()}</p>;
  return <p role="status">{m.race_plan_weather()}: {source.weather === "dry" ? m.race_plan_weather_dry() : m.race_plan_weather_wet()}</p>;
}

function RaceLengthField({ mode, laps, minutes, onLaps, onMinutes }: { mode: "laps" | "time"; laps: number; minutes: number; onLaps(value: number): void; onMinutes(value: number): void }) {
  const { m, Input } = useRaceStrategyHost();
  if (mode === "laps") return <label className="min-w-0 text-app-detail">{m.race_plan_total_laps()}<Input required className={fieldClass} type="number" min={1} max={10000} step={1} value={laps} onChange={(event) => onLaps(Number(event.target.value))} /></label>;
  return <label className="min-w-0 text-app-detail">{m.race_plan_duration_minutes()}<Input required className={fieldClass} type="number" min={0.01} max={10080} step="any" value={minutes} onChange={(event) => onMinutes(Number(event.target.value))} /></label>;
}

interface GeneratorForm {
  name: string; mode: "laps" | "time"; minutes: number; totalLaps: number | null; weather: RacePlanWeather;
  capacity: string; reserve: string; energyReserve: string;
}

function generatedDraft(gameId: GameId, source: RacePlanBaseline | null, form: GeneratorForm, thresholds: (compound: string) => TireThresholds): RacePlanInput | null {
  const name = form.name.trim();
  const generation = parseConstraints(source?.fuelUnit === "tankFraction", form.capacity, form.reserve, form.energyReserve);
  if (!source || !name || name.length > 120 || form.totalLaps == null || !generation) return null;
  const stints = generateRacePlanStints(source, form.totalLaps, generation.fuelCapacity, generation.fuelReserve, thresholds, generation.energyReserveFraction);
  if (!stints) return null;
  const raceLength: RacePlanInput["raceLength"] = form.mode === "time" ? { mode: "time", durationSeconds: form.minutes * 60, averageLapSeconds: source.averageLapSeconds! } : { mode: "laps" };
  return { name, gameId, carId: source.carId, trackId: source.trackId, pi: source.pi, totalLaps: form.totalLaps, raceLength,
    fuelUnit: source.fuelUnit, weather: form.weather, notes: "", generation, stints };
}

function useGenerationEvidence(gameId: GameId, carId: string, trackId: string, weather: RacePlanWeather) {
  const { api } = useRaceStrategyHost();
  return useQuery({
    queryKey: ["race-plan-generation-evidence", gameId, trackId, carId, weather],
    enabled: !!trackId && !!carId,
    queryFn: async ({ signal }) => RacePlanGenerationEvidenceResponseSchema.parse(await api.generationEvidence(gameId, carId, trackId, weather, signal)),
    refetchOnMount: "always",
  });
}

type Conditions = { trackId: string; carId: string; weather: RacePlanWeather };

/** Seeds track and car from the newest owned session until the driver picks conditions. */
function useGeneratorConditions(latest: SessionMeta | undefined) {
  const [conditions, setConditions] = useState<Conditions>({ trackId: "", carId: "", weather: "any" });
  const [initialized, setInitialized] = useState(false);
  useEffect(() => {
    if (initialized || !latest) return;
    setConditions((current) => ({ ...current, trackId: latest.trackId, carId: latest.carId }));
    setInitialized(true);
  }, [initialized, latest]);
  const changeConditions = (patch: Partial<Conditions>) => {
    setInitialized(true);
    setConditions((current) => ({ ...current, ...patch }));
  };
  return { conditions, changeConditions };
}

type RetryableQuery = { isError: boolean; refetch(): unknown };

function GeneratorAlerts({ gameId, catalog, evidence }: { gameId: GameId; catalog: Record<"sessions" | "trackCatalog" | "carCatalog", RetryableQuery>; evidence: RetryableQuery }) {
  const { m } = useRaceStrategyHost();
  const { sessions, trackCatalog, carCatalog } = catalog;
  return <>
    {gameId === "lmu" && <p className="max-w-prose text-app-detail text-app-text-muted">{m.race_plan_energy_assumption()}</p>}
    <RetryAlert when={sessions.isError} message={m.race_plan_sources_error()} onRetry={() => void sessions.refetch()} />
    <RetryAlert when={trackCatalog.isError} message={m.race_plan_catalogue_error()} onRetry={() => void trackCatalog.refetch()} />
    <RetryAlert when={carCatalog.isError} message={m.race_plan_catalogue_error()} onRetry={() => void carCatalog.refetch()} />
    <RetryAlert when={evidence.isError} message={m.strategy_stints_error()} onRetry={() => void evidence.refetch()} />
  </>;
}

function GeneratorStatus({ gameId, weather, source, loading, missingEvidence, mode, totalLaps, error }: {
  gameId: GameId; weather: RacePlanWeather; source: RacePlanBaseline | null; loading: boolean; missingEvidence: boolean; mode: "laps" | "time"; totalLaps: number | null; error: boolean;
}) {
  const { m } = useRaceStrategyHost();
  const estimate = () => totalLaps == null ? m.race_plan_time_unavailable() : m.race_plan_time_estimate({ laps: totalLaps, seconds: source!.averageLapSeconds!.toFixed(2) });
  return <>
    <WeatherNote weather={weather} source={source} />
    {loading && <p role="status">{m.common_loading()}</p>}
    {missingEvidence && <p role="status" className="text-app-detail text-app-text-muted">{m.race_plan_generator_no_evidence()}</p>}
    {source && <GenerationEvidence gameId={gameId} source={source} />}
    {mode === "time" && <p role="status" className="text-app-detail tabular-nums">{estimate()}</p>}
    {error && <p role="alert" className="text-app-detail text-status-danger">{m.race_plan_generate_error()}</p>}
  </>;
}

function useGeneratorForm() {
  const [name, setName] = useState("");
  const [mode, setMode] = useState<"laps" | "time">("laps");
  const [laps, setLaps] = useState(20);
  const [minutes, setMinutes] = useState(60);
  const [capacity, setCapacity] = useState("");
  const [reserve, setReserve] = useState("0");
  const [energyReserve, setEnergyReserve] = useState("0");
  const [error, setError] = useState(false);
  return { name, setName, mode, setMode, laps, setLaps, minutes, setMinutes, capacity, setCapacity, reserve, setReserve, energyReserve, setEnergyReserve, error, setError };
}

function generatorReadiness(catalog: Record<"sessions" | "trackCatalog" | "carCatalog", { isPending?: boolean; isLoading?: boolean; isError: boolean }>, evidence: { isPending: boolean; isFetching: boolean; isError: boolean }, selected: boolean, source: RacePlanBaseline | null, totalLaps: number | null) {
  const evidenceLoading = selected && (evidence.isPending || evidence.isFetching);
  const loading = !!catalog.trackCatalog.isPending || !!catalog.carCatalog.isPending || !!catalog.sessions.isLoading || evidenceLoading;
  return {
    loading,
    blocked: loading || !source || catalog.sessions.isError || evidence.isError || !totalLaps,
    missingEvidence: !loading && selected && !source && !evidence.isError,
  };
}

function StrategyGenerator({ gameId, onGenerate }: { gameId: GameId; onGenerate(input: RacePlanInput, baseline: RacePlanBaseline): void }) {
  const { m, useSettings, Button, Input, Select, SearchSelect } = useRaceStrategyHost();
  const catalog = useGeneratorCatalog(gameId);
  const { conditions, changeConditions } = useGeneratorConditions(catalog.latest);
  const { trackId, carId, weather } = conditions;
  const { displaySettings } = useSettings();
  const evidence = useGenerationEvidence(gameId, carId, trackId, weather);
  const source = evidence.data?.baseline ?? null;
  const form = useGeneratorForm();
  const { name, mode, minutes, capacity, reserve, energyReserve } = form;
  const totalLaps = mode === "time" ? estimateRaceLaps(minutes * 60, source?.averageLapSeconds ?? 0) : form.laps;
  const resetConditions = (patch: Partial<Conditions>) => {
    changeConditions(patch);
    form.setCapacity(""); form.setError(false);
  };
  const thresholds = (compound: string) => getTireThresholds(displaySettings.tireThresholdOverrides ?? {}, gameId, compound);
  const generate = () => {
    const draft = generatedDraft(gameId, source, { name, mode, minutes, totalLaps, weather, capacity, reserve, energyReserve }, thresholds);
    if (draft && source) onGenerate(draft, source);
    else form.setError(true);
  };
  const selected = !!trackId && !!carId;
  const { loading, blocked, missingEvidence } = generatorReadiness(catalog, evidence, selected, source, totalLaps);
  return <section data-testid="race-strategy-generator" className="space-y-3 rounded border border-app-border bg-app-surface p-4">
    <h2 className="text-app-heading font-semibold">{m.race_plan_generate()}</h2>
    <p className="max-w-prose text-app-subtext text-app-text-muted">{m.race_plan_generate_help()}</p>
    <GeneratorAlerts gameId={gameId} catalog={catalog} evidence={evidence} />
    <form onSubmit={(event) => { event.preventDefault(); generate(); }} className="space-y-3">
      <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className="min-w-0 text-app-detail">{m.race_plan_name()}<Input required maxLength={120} className={fieldClass} value={name} onChange={(event) => form.setName(event.target.value)} /></label>
        <label className="min-w-0 text-app-detail">{m.analyse_track_label()}<SearchSelect ariaLabel={m.analyse_track_label()} placeholder={m.race_plan_select_track()} className={fieldClass} value={trackId} onChange={(value) => resetConditions({ trackId: value })} options={catalog.tracks.map((id) => ({ value: id, label: catalog.trackLabel(id) }))} /></label>
        <label className="min-w-0 text-app-detail">{m.analyse_car_label()}<SearchSelect ariaLabel={m.analyse_car_label()} placeholder={m.race_plan_select_car()} className={fieldClass} value={carId} onChange={(value) => resetConditions({ carId: value })} options={catalog.cars.map((id) => ({ value: id, label: catalog.carLabel(id) }))} /></label>
        <label className="min-w-0 text-app-detail">{m.race_plan_weather()}<Select aria-label={m.race_plan_weather()} className={fieldClass} value={weather} onChange={(event) => resetConditions({ weather: event.target.value as RacePlanWeather })}><option value="any">{m.race_plan_weather_any()}</option><option value="dry">{m.race_plan_weather_dry()}</option><option value="wet">{m.race_plan_weather_wet()}</option></Select></label>
        <label className="min-w-0 text-app-detail">{m.race_plan_length_mode()}<Select aria-label={m.race_plan_length_mode()} className={fieldClass} value={mode} onChange={(event) => form.setMode(event.target.value as "laps" | "time")}><option value="laps">{m.label_laps()}</option><option value="time">{m.race_plan_time()}</option></Select></label>
        <RaceLengthField mode={mode} laps={form.laps} minutes={minutes} onLaps={form.setLaps} onMinutes={form.setMinutes} />
        <ResourceFields gameId={gameId} fractional={source?.fuelUnit === "tankFraction"} energy={gameId === "lmu"} capacity={capacity} reserve={reserve} energyReserve={energyReserve} onCapacity={form.setCapacity} onReserve={form.setReserve} onEnergyReserve={form.setEnergyReserve} disabled={!source} />
      </div>
      <GeneratorStatus gameId={gameId} weather={weather} source={source} loading={loading} missingEvidence={missingEvidence} mode={mode} totalLaps={totalLaps} error={form.error} />
      <Button variant="app-primary" type="submit" disabled={blocked}>{m.race_plan_generate()}</Button>
    </form>
  </section>;
}

function useMountedRef() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return mounted;
}

function initialResources(plan: RacePlan) {
  const factor = plan.fuelUnit === "tankFraction" ? 100 : 1;
  const generation = plan.generation;
  return {
    capacity: generation ? String(generation.fuelCapacity * factor) : "",
    reserve: String((generation?.fuelReserve ?? 0) * factor),
    energyReserve: String((generation?.energyReserveFraction ?? 0) * 100),
  };
}

function StrategyRecalculator({ plan, onGenerate }: { plan: RacePlan; onGenerate(input: RacePlanInput, sources: StintSummary[]): void }) {
  const { m, Button } = useRaceStrategyHost();
  const recalculate = useRecalculateRacePlan();
  const mounted = useMountedRef();
  const fractional = plan.fuelUnit === "tankFraction";
  const [initial] = useState(() => initialResources(plan));
  const [capacity, setCapacity] = useState(initial.capacity);
  const [reserve, setReserve] = useState(initial.reserve);
  const [energyReserve, setEnergyReserve] = useState(initial.energyReserve);
  const [invalid, setInvalid] = useState(false);
  const submit = async () => {
    const generation = parseConstraints(fractional, capacity, reserve, energyReserve);
    setInvalid(!generation);
    if (!generation) return;
    const result = await recalculate.mutateAsync({ id: plan.id, generation }).catch(() => null);
    // Mutation retains the error and form values for retry.
    if (!result || !mounted.current) return;
    onGenerate({ ...result.draft, name: m.race_plan_copy_name({ name: result.draft.name }).slice(0, 120) }, result.sources);
  };
  return <section data-testid="race-strategy-recalculator" className="space-y-3 rounded border border-app-border bg-app-surface p-4">
    <h2 className="text-app-heading font-semibold">{m.race_plan_recalculate()} · {plan.name}</h2>
    <p className="max-w-prose text-app-subtext text-app-text-muted">{m.race_plan_recalculate_help()}</p>
    {plan.gameId === "lmu" && <p className="max-w-prose text-app-detail text-app-text-muted">{m.race_plan_energy_assumption()}</p>}
    <form onSubmit={(event) => { event.preventDefault(); void submit(); }} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3"><ResourceFields gameId={plan.gameId} fractional={fractional} energy={plan.gameId === "lmu"} capacity={capacity} reserve={reserve} energyReserve={energyReserve} onCapacity={setCapacity} onReserve={setReserve} onEnergyReserve={setEnergyReserve} disabled={recalculate.isPending} /></div>
      {(invalid || recalculate.isError) && <p role="alert" className="text-app-detail text-status-danger">{m.race_plan_recalculate_error()}</p>}
      <Button type="submit" variant="app-primary" disabled={recalculate.isPending}>{recalculate.isPending ? m.common_loading() : m.race_plan_recalculate()}</Button>
    </form>
  </section>;
}

type Editor = { plan?: RacePlan; draft?: RacePlanInput; baseline?: RacePlanBaseline; sources?: StintSummary[]; original?: RacePlan };

function sourceFuelRate(source: StintSummary, m: RaceStrategyMessages): string {
  const value = source.fuel.value;
  if (value == null) return m.strategy_unavailable();
  return source.fuelUnit === "L" ? m.strategy_rate_litres({ value: value.toFixed(2) }) : m.strategy_rate_points({ value: (value * 100).toFixed(2) });
}

function LatestEvidence({ sources }: { sources: StintSummary[] }) {
  const { m } = useRaceStrategyHost();
  const rateText = (value: number | null) => value == null ? m.strategy_unavailable() : m.strategy_rate_points({ value: (value * 100).toFixed(2) });
  return <section aria-label={m.race_plan_latest_evidence()} className="space-y-2 rounded border border-app-border bg-app-surface-alt p-3 text-app-detail">
    <h2 className="font-semibold">{m.race_plan_latest_evidence()}</h2>
    {sources.map((source) => <div key={source.id} className="space-y-1 break-words tabular-nums">
      <p>{m.review_session()} {source.sessionId} · {m.strategy_stint({ ordinal: source.ordinal })} · {new Date(source.endedAt ?? source.startedAt).toLocaleString()}</p>
      <p>{m.strategy_average_lap()}: {source.averageLapSeconds?.toFixed(2) ?? m.strategy_unavailable()} s · {m.strategy_fuel_rate()}: {sourceFuelRate(source, m)} · {m.strategy_eligible_laps({ count: source.fuel.eligibleLaps })}</p>
      <p>{source.tires.map((rate, index) => `${["FL", "FR", "RL", "RR"][index]} ${rateText(rate.value)}`).join(" · ")}</p>
      {source.gameId === "lmu" && <p>{m.race_plan_energy_rate({ value: source.virtualEnergy?.value == null ? m.strategy_unavailable() : (source.virtualEnergy.value * 100).toFixed(2) })}</p>}
      {source.compatibility.setupKey == null && <p className="text-app-text-muted">{m.strategy_setup_uncertain()}</p>}
    </div>)}
  </section>;
}

function PlanEditor({ editing, gameId, sessionId, saving, onSavingChange, onClose }: { editing: Editor; gameId: GameId; sessionId?: number; saving: boolean; onSavingChange(saving: boolean): void; onClose(): void }) {
  const { m, Button } = useRaceStrategyHost();
  const { original, draft } = editing;
  return <>
    <Button variant="app-outline" disabled={saving} onClick={onClose}>{m.race_plan_strategies()}</Button>
    {original && draft && <p data-testid="recalculation-summary" className="text-app-detail tabular-nums">{m.race_plan_recalculated_summary({ beforeLaps: original.totalLaps, afterLaps: draft.totalLaps, beforeStops: original.stints.length - 1, afterStops: draft.stints.length - 1 })}</p>}
    {editing.sources && <LatestEvidence sources={editing.sources} />}
    <RaceStrategyPlanner key={editing.plan?.id ?? "generated"} gameId={gameId} sessionId={sessionId} initialPlan={editing.plan} initialDraft={draft} initialBaseline={editing.baseline} initialSources={editing.sources} onSavingChange={onSavingChange} />
  </>;
}

function SavedPlanRow({ plan, loaded, loadDisabled, deleteDisabled, onOpen, onRecalculate, onToggleLoaded, onDelete }: {
  plan: RacePlan; loaded: boolean; loadDisabled: boolean; deleteDisabled: boolean;
  onOpen(): void; onRecalculate(): void; onToggleLoaded(): void; onDelete(): void;
}) {
  const { m, Button } = useRaceStrategyHost();
  return <li className="grid min-w-0 gap-3 p-3 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
    <div className="min-w-0 space-y-1">
      <button type="button" className="max-w-full break-words text-left text-app-subtext font-semibold text-app-text hover:text-app-accent focus-visible:outline-2 focus-visible:outline-app-accent" onClick={onOpen}>{plan.name}</button>
      <p className="break-words text-app-detail text-app-text-muted">{m.analyse_car_label()}: {plan.carId} · {m.analyse_track_label()}: {plan.trackId}</p>
      <p className="text-app-detail tabular-nums">{m.race_plan_laps({ count: plan.totalLaps })} · {m.race_plan_stints()}: {plan.stints.length}{loaded && <span className="ml-2 text-app-accent">{m.race_plan_loaded()}</span>}</p>
    </div>
    <div className="flex min-w-0 flex-wrap gap-2" role="group" aria-label={plan.name}>
      <Button variant="app-outline" size="app-sm" onClick={onRecalculate}>{m.race_plan_recalculate()}</Button>
      <Button variant="app-outline" size="app-sm" disabled={loadDisabled} onClick={onToggleLoaded}>{loaded ? m.race_plan_unload() : m.race_plan_load()}</Button>
      <Button variant="app-ghost" size="app-sm" disabled={deleteDisabled} onClick={onDelete}>{m.race_plan_delete()}</Button>
    </div>
  </li>;
}

function SavedPlans({ gameId, onOpen, onRecalculate }: { gameId: GameId; onOpen(plan: RacePlan): void; onRecalculate(plan: RacePlan): void }) {
  const { m } = useRaceStrategyHost();
  const plans = useRacePlans(gameId);
  const active = useActiveRacePlans();
  const activate = useSetActiveRacePlan();
  const remove = useDeleteRacePlan(gameId);
  const [error, setError] = useState<string | null>(null);
  const saved = plans.data?.plans ?? [];
  const isLoaded = (plan: RacePlan) => active.data?.plans.some((item) => item.gameId === plan.gameId && item.carId === plan.carId && item.trackId === plan.trackId && item.id === plan.id) ?? false;
  const toggleLoaded = (plan: RacePlan) => {
    setError(null);
    activate.mutate({ gameId: plan.gameId, carId: plan.carId, trackId: plan.trackId, planId: isLoaded(plan) ? null : plan.id }, { onError: () => setError(m.race_plan_load_error()) });
  };
  const deletePlan = (plan: RacePlan) => {
    setError(null);
    remove.mutate(plan.id, { onError: () => setError(m.race_plan_delete_error()) });
  };
  const loadDisabled = activate.isPending || active.isError || active.isLoading;
  return <section aria-label={m.race_plan_saved()} className="space-y-3">
    {plans.isLoading && <p role="status" className="text-app-detail">{m.common_loading()}</p>}
    <RetryAlert when={plans.isError} message={m.race_plan_load_error()} onRetry={() => void plans.refetch()} />
    <RetryAlert when={active.isError} message={m.race_plan_live_error()} onRetry={() => void active.refetch()} />
    {!plans.isLoading && !plans.isError && plans.data?.plans.length === 0 && <p className="rounded border border-app-border bg-app-surface p-4 text-app-subtext text-app-text-muted">{m.race_plan_empty()}</p>}
    {error && <p role="alert" className="text-app-detail text-status-danger">{error}</p>}
    {saved.length > 0 && <div data-testid="saved-strategies-table" className="overflow-hidden rounded border border-app-border bg-app-surface"><ul className="divide-y divide-app-border">
      {saved.map((plan) => <SavedPlanRow key={plan.id} plan={plan} loaded={isLoaded(plan)} loadDisabled={loadDisabled} deleteDisabled={remove.isPending}
        onOpen={() => onOpen(plan)} onRecalculate={() => { onRecalculate(plan); setError(null); }} onToggleLoaded={() => toggleLoaded(plan)} onDelete={() => deletePlan(plan)} />)}
    </ul></div>}
  </section>;
}

export function RaceStrategiesPage({ gameId, sessionId }: { gameId: GameId; sessionId?: number }) {
  const { m, Button } = useRaceStrategyHost();
  const [generating, setGenerating] = useState(sessionId != null);
  const [recalculating, setRecalculating] = useState<RacePlan | null>(null);
  const [editing, setEditing] = useState<Editor | null>(null);
  const [saving, setSaving] = useState(false);
  const openEditor = (editor: Editor) => { setEditing(editor); setGenerating(false); setRecalculating(null); };
  if (editing) {
    return <section className="min-w-0 space-y-4" data-testid="race-strategies-page">
      <header className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-app-title font-semibold">{m.race_plan_strategies()}</h1></header>
      <PlanEditor editing={editing} gameId={gameId} sessionId={sessionId} saving={saving} onSavingChange={setSaving} onClose={() => setEditing(null)} />
    </section>;
  }
  return <section className="min-w-0 space-y-4" data-testid="race-strategies-page">
    <header className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-app-title font-semibold">{m.race_plan_strategies()}</h1><div className="flex flex-wrap gap-2">
      <Button variant="app-primary" onClick={() => { setGenerating(true); setRecalculating(null); }}>{m.race_plan_generate()}</Button>
    </div></header>
    {recalculating && <StrategyRecalculator key={recalculating.id} plan={recalculating} onGenerate={(draft, sources) => openEditor({ draft, sources, baseline: aggregateRacePlanEvidence(sources, draft.weather ?? "any") ?? undefined, original: recalculating })} />}
    {generating && !recalculating && <StrategyGenerator gameId={gameId} onGenerate={(draft, baseline) => openEditor({ draft, baseline })} />}
    <SavedPlans gameId={gameId} onOpen={(plan) => openEditor({ plan })} onRecalculate={(plan) => { setRecalculating(plan); setGenerating(false); }} />
  </section>;
}
