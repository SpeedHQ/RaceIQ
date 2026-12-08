import { Link } from "@tanstack/react-router";
import { getGame } from "@raceiq/shared/games/registry";
import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { GameId } from "@raceiq/shared/games/ids";
import { estimateRaceLaps, RacePlanGenerationEvidenceResponseSchema, RacePlanGenerationSchema, type RacePlan, type RacePlanBaseline, type RacePlanGeneration, type RacePlanInput, type RacePlanSummary, type RacePlanWeather } from "@raceiq/shared/racing/live/race-plan";
import { generateRacePlanStints } from "../contracts/generate-race-plan";
import { planningRate } from "../contracts/planning-rate";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { useRaceStrategyHost } from "./host";
import { useActiveRacePlans, useDeleteRacePlan, useFetchRacePlan, useRacePlanSummaries, useRecalculateRacePlan, useSetActiveRacePlan } from "./race-plans";
import { RaceStrategyPlanner } from "./RaceStrategyPlanner";
import { useCatalogLabels } from "./catalog-labels";
import { aggregateRacePlanEvidence } from "@raceiq/shared/racing/live/race-plan-evidence";
import { supportsRaceRefueling } from "../contracts/race-rules";
import { useStrategyFormat } from "./strategy-format";
import type { RaceStrategyMessages } from "../contracts";
import type { TireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";

const fieldClass = "mt-1 w-full bg-app-surface-alt text-app-detail";

type ResourceField = "capacity" | "reserve" | "energyReserve" | "margin";
type ResourceValues = Record<ResourceField, string>;
type ResourceErrors = Partial<Record<ResourceField, string>>;

function FieldError({ id, message }: { id: string; message?: string }) {
  return message ? <p id={id} role="alert" className="mt-1 text-app-detail text-status-danger">{message}</p> : null;
}

function invalidProps(id: string, message?: string) {
  return message ? { "aria-invalid": true as const, "aria-describedby": id } : {};
}

function ResourceFields({ gameId, fractional, energy, values, errors, onChange, disabled }: {
  gameId: GameId; fractional: boolean; energy: boolean; values: ResourceValues; errors: ResourceErrors;
  onChange(field: ResourceField, value: string): void; disabled?: boolean;
}) {
  const { m, Input } = useRaceStrategyHost();
  const uid = useId();
  const errorId = (field: ResourceField) => `${uid}-${field}-error`;
  return <>
    <div className="min-w-0"><label className="block text-app-detail">{supportsRaceRefueling(gameId) ? m.race_plan_capacity() : m.race_plan_start_fuel()} ({fractional ? "%" : "L"})<Input required className={fieldClass} type="number" min={0.001} max={fractional ? 100 : undefined} step="any" value={values.capacity} disabled={disabled} {...invalidProps(errorId("capacity"), errors.capacity)} onChange={(event) => onChange("capacity", event.target.value)} /></label><FieldError id={errorId("capacity")} message={errors.capacity} /></div>
    <div className="min-w-0"><label className="block text-app-detail">{supportsRaceRefueling(gameId) ? m.race_plan_reserve() : m.race_plan_finish_reserve()} ({fractional ? "%" : "L"})<Input required className={fieldClass} type="number" min={0} max={fractional ? 100 : undefined} step="any" value={values.reserve} disabled={disabled} {...invalidProps(errorId("reserve"), errors.reserve)} onChange={(event) => onChange("reserve", event.target.value)} /></label><FieldError id={errorId("reserve")} message={errors.reserve} /></div>
    {energy && <div className="min-w-0"><label className="block text-app-detail">{m.race_plan_energy_reserve()} (%)<Input required className={fieldClass} type="number" min={0} max={99.99} step="any" value={values.energyReserve} disabled={disabled} {...invalidProps(errorId("energyReserve"), errors.energyReserve)} onChange={(event) => onChange("energyReserve", event.target.value)} /></label><FieldError id={errorId("energyReserve")} message={errors.energyReserve} /></div>}
    <div className="min-w-0"><label className="block text-app-detail">{m.race_plan_safety_margin()}<Input required className={fieldClass} type="number" min={0} max={50} step="any" value={values.margin} disabled={disabled} {...invalidProps(errorId("margin"), errors.margin)} onChange={(event) => onChange("margin", event.target.value)} /></label><FieldError id={errorId("margin")} message={errors.margin} /></div>
  </>;
}

function numberOrNaN(value: string) {
  return value.trim() === "" ? Number.NaN : Number(value);
}

function resourceErrors(m: RaceStrategyMessages, fractional: boolean, energy: boolean, values: ResourceValues): ResourceErrors {
  const errors: ResourceErrors = {};
  const capacity = numberOrNaN(values.capacity);
  const capacityValid = Number.isFinite(capacity) && capacity > 0 && (!fractional || capacity <= 100);
  if (!capacityValid) errors.capacity = m.race_plan_error_capacity_invalid();
  const reserve = numberOrNaN(values.reserve);
  if (!Number.isFinite(reserve) || reserve < 0) errors.reserve = m.race_plan_error_reserve_invalid();
  else if (capacityValid && reserve >= capacity) errors.reserve = m.race_plan_error_reserve_too_high();
  const energyReserve = numberOrNaN(values.energyReserve);
  if (energy && (!Number.isFinite(energyReserve) || energyReserve < 0 || energyReserve > 99.99)) errors.energyReserve = m.race_plan_error_energy_reserve_invalid();
  const margin = values.margin.trim() === "" ? 0 : Number(values.margin);
  if (!Number.isFinite(margin) || margin < 0 || margin > 50) errors.margin = m.race_plan_error_safety_margin_invalid();
  return errors;
}

function parseConstraints(fractional: boolean, values: ResourceValues): RacePlanGeneration | null {
  const { capacity, reserve, energyReserve, margin } = values;
  if (!capacity.trim() || !reserve.trim() || !energyReserve.trim()) return null;
  const factor = fractional ? 100 : 1;
  const parsed = RacePlanGenerationSchema.safeParse({ fuelCapacity: Number(capacity) / factor, fuelReserve: Number(reserve) / factor, energyReserveFraction: Number(energyReserve) / 100, safetyMarginFraction: (margin.trim() === "" ? 0 : Number(margin)) / 100 });
  return parsed.success && (!fractional || parsed.data.fuelCapacity <= 1) ? parsed.data : null;
}

function marginFraction(margin: string) {
  const value = margin.trim() === "" ? 0 : Number(margin) / 100;
  return Number.isFinite(value) && value >= 0 && value <= 0.5 ? value : 0;
}

function useResourceValues(defaults: ResourceValues) {
  const [typed, setTyped] = useState<Partial<ResourceValues>>({});
  const values: ResourceValues = { ...defaults, ...typed };
  const change = (field: ResourceField, value: string) => setTyped((current) => ({ ...current, [field]: value }));
  return { values, change };
}

/** Tank capacity from live telemetry, only when it describes the selected game, car and track. */
function useLiveCapacity(gameId: GameId, carId: string, trackId: string, fractional: boolean): string | null {
  const { useTelemetryState } = useRaceStrategyHost();
  const view = useTelemetryState((state) => state.telemetryView);
  const capacity = view?.fuel.capacity;
  if (!view || view.simulator !== gameId || view.identity.carId !== carId || view.identity.trackId !== trackId) return null;
  if (capacity == null || !Number.isFinite(capacity) || capacity <= 0) return null;
  return fractional ? "100" : String(capacity);
}

function RetryAlert({ when, message, onRetry }: { when: boolean; message: string; onRetry(): void }) {
  const { m, Button } = useRaceStrategyHost();
  if (!when) return null;
  return <p role="alert">{message} <Button variant="app-ghost" onClick={onRetry}>{m.strategy_retry()}</Button></p>;
}

function GenerationEvidence({ gameId, source, safetyMarginFraction }: { gameId: GameId; source: RacePlanBaseline; safetyMarginFraction: number }) {
  const { m } = useRaceStrategyHost();
  const { strategyRateText } = useStrategyFormat();
  const { carLabel, trackLabel } = useCatalogLabels(gameId);
  const energy = source.virtualEnergy?.value;
  const planned = planningRate(source, "fuel", safetyMarginFraction);
  const plannedText = planned == null ? m.strategy_unavailable() : source.fuelUnit === "L" ? m.strategy_rate_litres({ value: planned.toFixed(2) }) : m.strategy_rate_points({ value: (planned * 100).toFixed(2) });
  return <div className="text-app-detail text-app-text-muted" data-testid="generation-evidence">
    <p>{carLabel(source.carId)} / {trackLabel(source.trackId)} · {m.race_plan_sources_count({ count: new Set(source.sources.map((item) => item.sessionId)).size })}</p>
    <p>{m.strategy_completed_laps({ count: source.sources.reduce((total, item) => total + item.completedLaps, 0) })}</p>
    <p>{m.strategy_fuel_rate()} · {strategyRateText(source.fuel)} · {m.strategy_eligible_laps({ count: source.fuel.eligibleLaps })}</p>
    <p>{m.race_plan_planning_rate()} · {plannedText}</p>
    {source.tires.map((rate, index) => <p key={index}>{["FL", "FR", "RL", "RR"][index]} · {strategyRateText(rate)} · {m.strategy_eligible_laps({ count: rate.eligibleLaps })} · {source.compounds[index] ?? m.strategy_unavailable()}</p>)}
    {gameId === "lmu" && <p>{m.race_plan_energy_rate({ value: energy == null ? m.strategy_unavailable() : (energy * 100).toFixed(2) })}</p>}
    <ul aria-label={m.race_plan_sources_label()}>{source.sources.map((item) => <li key={`${item.sessionId}:${item.id}`}><Link className="underline" to="/$gameid/sessions/$sessionId/analyse" params={{ gameid: getGame(gameId).routePrefix, sessionId: String(item.sessionId) }} hash={`stint-${encodeURIComponent(item.id)}`}>{new Date(item.endedAt ?? item.startedAt).toLocaleDateString()} <span className="text-app-text-muted">· {m.review_session()} {item.sessionId}</span> · {m.strategy_eligible_laps({ count: item.fuel.eligibleLaps })}</Link></li>)}</ul>
  </div>;
}

function WeatherNote({ weather, source }: { weather: RacePlanWeather; source: RacePlanBaseline | null }) {
  const { m } = useRaceStrategyHost();
  if (weather !== "any" || !source) return null;
  if (source.weather === "unknown") return <p role="status">{m.race_plan_weather_unknown()}</p>;
  return <p role="status">{m.race_plan_weather()}: {source.weather === "dry" ? m.race_plan_weather_dry() : m.race_plan_weather_wet()}</p>;
}

function RaceLengthField({ mode, laps, minutes, onLaps, onMinutes, error }: { mode: "laps" | "time"; laps: number; minutes: number; onLaps(value: number): void; onMinutes(value: number): void; error?: string }) {
  const { m, Input } = useRaceStrategyHost();
  const errorId = `${useId()}-length-error`;
  const invalid = invalidProps(errorId, error);
  return <div className="min-w-0">
    {mode === "laps"
      ? <label className="block text-app-detail">{m.race_plan_total_laps()}<Input required className={fieldClass} type="number" min={1} max={10000} step={1} value={laps} {...invalid} onChange={(event) => onLaps(Number(event.target.value))} /></label>
      : <label className="block text-app-detail">{m.race_plan_duration_minutes()}<Input required className={fieldClass} type="number" min={0.01} max={10080} step="any" value={minutes} {...invalid} onChange={(event) => onMinutes(Number(event.target.value))} /></label>}
    <FieldError id={errorId} message={error} />
  </div>;
}

interface GeneratorForm {
  name: string; mode: "laps" | "time"; minutes: number; totalLaps: number | null; weather: RacePlanWeather;
  values: ResourceValues;
}

type GeneratorErrors = ResourceErrors & { name?: string; evidence?: string; length?: string };

function generatorErrors(m: RaceStrategyMessages, source: RacePlanBaseline | null, form: GeneratorForm, energy: boolean): GeneratorErrors {
  const errors: GeneratorErrors = {};
  const name = form.name.trim();
  if (!name) errors.name = m.race_plan_error_name_required();
  else if (name.length > 120) errors.name = m.race_plan_error_name_too_long();
  if (!source) {
    errors.evidence = m.race_plan_generator_no_evidence();
    return errors;
  }
  Object.assign(errors, resourceErrors(m, source.fuelUnit === "tankFraction", energy, form.values));
  if (form.totalLaps == null || !Number.isInteger(form.totalLaps) || form.totalLaps < 1 || form.totalLaps > 10_000) errors.length = m.race_plan_error_race_length();
  return errors;
}

function generatedDraft(gameId: GameId, source: RacePlanBaseline, form: GeneratorForm, generation: RacePlanGeneration, thresholds: (compound: string) => TireThresholds): RacePlanInput | null {
  const totalLaps = form.totalLaps!;
  const stints = generateRacePlanStints(source, totalLaps, generation.fuelCapacity, generation.fuelReserve, thresholds, generation.energyReserveFraction, generation.safetyMarginFraction);
  if (!stints) return null;
  const raceLength: RacePlanInput["raceLength"] = form.mode === "time" ? { mode: "time", durationSeconds: form.minutes * 60, averageLapSeconds: source.averageLapSeconds! } : { mode: "laps" };
  return { name: form.name.trim(), gameId, carId: source.carId, trackId: source.trackId, pi: source.pi, totalLaps, raceLength,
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

function GeneratorStatus({ gameId, weather, source, loading, missingEvidence, mode, totalLaps, safetyMarginFraction, evidenceErrorId, evidenceError, fitError, fitErrorId }: {
  gameId: GameId; weather: RacePlanWeather; source: RacePlanBaseline | null; loading: boolean; missingEvidence: boolean; mode: "laps" | "time"; totalLaps: number | null;
  safetyMarginFraction: number; evidenceErrorId: string; evidenceError?: string; fitError?: string; fitErrorId: string;
}) {
  const { m } = useRaceStrategyHost();
  const estimate = () => totalLaps == null ? m.race_plan_time_unavailable() : m.race_plan_time_estimate({ laps: totalLaps, seconds: source!.averageLapSeconds!.toFixed(2) });
  return <>
    <WeatherNote weather={weather} source={source} />
    {loading && <p role="status">{m.common_loading()}</p>}
    {evidenceError ? <p id={evidenceErrorId} role="alert" className="text-app-detail text-status-danger">{evidenceError}</p>
      : missingEvidence && <p role="status" className="text-app-detail text-app-text-muted">{m.race_plan_generator_no_evidence()}</p>}
    {source && <GenerationEvidence gameId={gameId} source={source} safetyMarginFraction={safetyMarginFraction} />}
    {mode === "time" && <p role="status" className="text-app-detail tabular-nums">{estimate()}</p>}
    <FieldError id={fitErrorId} message={fitError} />
  </>;
}

function useGeneratorForm() {
  const [name, setName] = useState("");
  const [mode, setMode] = useState<"laps" | "time">("laps");
  const [laps, setLaps] = useState(20);
  const [minutes, setMinutes] = useState(60);
  const [submitted, setSubmitted] = useState(false);
  const [noFitKey, setNoFitKey] = useState<string | null>(null);
  return { name, setName, mode, setMode, laps, setLaps, minutes, setMinutes, submitted, setSubmitted, noFitKey, setNoFitKey };
}

function generatorReadiness(catalog: Record<"sessions" | "trackCatalog" | "carCatalog", { isPending?: boolean; isLoading?: boolean; isError: boolean }>, evidence: { isPending: boolean; isFetching: boolean; isError: boolean }, selected: boolean, source: RacePlanBaseline | null) {
  const evidenceLoading = selected && (evidence.isPending || evidence.isFetching);
  const loading = !!catalog.trackCatalog.isPending || !!catalog.carCatalog.isPending || !!catalog.sessions.isLoading || evidenceLoading;
  return {
    loading,
    blocked: loading || catalog.sessions.isError || evidence.isError,
    missingEvidence: !loading && selected && !source && !evidence.isError,
  };
}

function StrategyGenerator({ gameId, onGenerate }: { gameId: GameId; onGenerate(input: RacePlanInput, baseline: RacePlanBaseline): void }) {
  const { m, useSettings, Button, Input, Select, SearchSelect } = useRaceStrategyHost();
  const catalog = useCatalogLabels(gameId);
  const { conditions, changeConditions } = useGeneratorConditions(catalog.latest);
  const { trackId, carId, weather } = conditions;
  const { displaySettings } = useSettings();
  const evidence = useGenerationEvidence(gameId, carId, trackId, weather);
  const source = evidence.data?.baseline ?? null;
  const fractional = source?.fuelUnit === "tankFraction";
  const livePrefill = useLiveCapacity(gameId, carId, trackId, fractional);
  const form = useGeneratorForm();
  const { name, mode, minutes } = form;
  const resources = useResourceValues({ capacity: livePrefill ?? "", reserve: "0", energyReserve: "0", margin: "3" });
  const energy = gameId === "lmu";
  const totalLaps = mode === "time" ? estimateRaceLaps(minutes * 60, source?.averageLapSeconds ?? 0) : form.laps;
  const uid = useId();
  const nameErrorId = `${uid}-name-error`;
  const fitErrorId = `${uid}-fit-error`;
  const evidenceErrorId = `${uid}-evidence-error`;
  const thresholds = (compound: string) => getTireThresholds(displaySettings.tireThresholdOverrides ?? {}, gameId, compound);
  const generatorForm: GeneratorForm = { name, mode, minutes, totalLaps, weather, values: resources.values };
  const errors = generatorErrors(m, source, generatorForm, energy);
  const inputsKey = JSON.stringify([trackId, carId, weather, name, mode, minutes, totalLaps, resources.values]);
  const generate = () => {
    form.setSubmitted(true);
    const generation = parseConstraints(fractional, resources.values);
    if (Object.keys(errors).length > 0 || !source || !generation) return;
    const draft = generatedDraft(gameId, source, generatorForm, generation, thresholds);
    if (draft) onGenerate(draft, source);
    else form.setNoFitKey(inputsKey);
  };
  const shown = form.submitted ? errors : {};
  const fitError = form.noFitKey === inputsKey ? m.race_plan_error_no_fit() : undefined;
  const selected = !!trackId && !!carId;
  const { loading, blocked, missingEvidence } = generatorReadiness(catalog, evidence, selected, source);
  return <section data-testid="race-strategy-generator" className="space-y-3 rounded border border-app-border bg-app-surface p-4">
    <h2 className="text-app-heading font-semibold">{m.race_plan_generate()}</h2>
    <p className="max-w-prose text-app-subtext text-app-text-muted">{m.race_plan_generate_help()}</p>
    <GeneratorAlerts gameId={gameId} catalog={catalog} evidence={evidence} />
    <form noValidate onSubmit={(event) => { event.preventDefault(); generate(); }} className="space-y-3">
      <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div className="min-w-0"><label className="block text-app-detail">{m.race_plan_name()}<Input required className={fieldClass} value={name} {...invalidProps(nameErrorId, shown.name)} onChange={(event) => form.setName(event.target.value)} /></label><FieldError id={nameErrorId} message={shown.name} /></div>
        <label className="min-w-0 text-app-detail">{m.analyse_track_label()}<SearchSelect ariaLabel={m.analyse_track_label()} placeholder={m.race_plan_select_track()} className={fieldClass} value={trackId} onChange={(value) => changeConditions({ trackId: value })} options={catalog.tracks.map((id) => ({ value: id, label: catalog.trackLabel(id) }))} /></label>
        <label className="min-w-0 text-app-detail">{m.analyse_car_label()}<SearchSelect ariaLabel={m.analyse_car_label()} placeholder={m.race_plan_select_car()} className={fieldClass} value={carId} onChange={(value) => changeConditions({ carId: value })} options={catalog.cars.map((id) => ({ value: id, label: catalog.carLabel(id) }))} /></label>
        <label className="min-w-0 text-app-detail">{m.race_plan_weather()}<Select aria-label={m.race_plan_weather()} className={fieldClass} value={weather} onChange={(event) => changeConditions({ weather: event.target.value as RacePlanWeather })}><option value="any">{m.race_plan_weather_any()}</option><option value="dry">{m.race_plan_weather_dry()}</option><option value="wet">{m.race_plan_weather_wet()}</option></Select></label>
        <label className="min-w-0 text-app-detail">{m.race_plan_length_mode()}<Select aria-label={m.race_plan_length_mode()} className={fieldClass} value={mode} onChange={(event) => form.setMode(event.target.value as "laps" | "time")}><option value="laps">{m.label_laps()}</option><option value="time">{m.race_plan_time()}</option></Select></label>
        <RaceLengthField mode={mode} laps={form.laps} minutes={minutes} onLaps={form.setLaps} onMinutes={form.setMinutes} error={shown.length} />
        <ResourceFields gameId={gameId} fractional={fractional} energy={energy} values={resources.values} errors={shown} onChange={resources.change} disabled={!source} />
      </div>
      <GeneratorStatus gameId={gameId} weather={weather} source={source} loading={loading} missingEvidence={missingEvidence} mode={mode} totalLaps={totalLaps} safetyMarginFraction={marginFraction(resources.values.margin)} evidenceErrorId={evidenceErrorId} evidenceError={shown.evidence} fitError={fitError} fitErrorId={fitErrorId} />
      <Button variant="app-primary" type="submit" disabled={blocked} aria-describedby={fitError ? fitErrorId : undefined}>{m.race_plan_generate()}</Button>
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

function initialResources(plan: RacePlan): ResourceValues {
  const factor = plan.fuelUnit === "tankFraction" ? 100 : 1;
  const generation = plan.generation;
  return {
    capacity: generation ? String(generation.fuelCapacity * factor) : "",
    reserve: String((generation?.fuelReserve ?? 0) * factor),
    energyReserve: String((generation?.energyReserveFraction ?? 0) * 100),
    margin: String(Number(((generation?.safetyMarginFraction ?? 0) * 100).toFixed(4))),
  };
}

function StrategyRecalculator({ plan, onGenerate }: { plan: RacePlan; onGenerate(input: RacePlanInput, sources: StintSummary[]): void }) {
  const { m, Button } = useRaceStrategyHost();
  const recalculate = useRecalculateRacePlan();
  const mounted = useMountedRef();
  const fractional = plan.fuelUnit === "tankFraction";
  const [initial] = useState(() => initialResources(plan));
  const livePrefill = useLiveCapacity(plan.gameId, plan.carId, plan.trackId, fractional);
  const resources = useResourceValues({ ...initial, capacity: initial.capacity || livePrefill || "" });
  const energy = plan.gameId === "lmu";
  const [submitted, setSubmitted] = useState(false);
  const errors = resourceErrors(m, fractional, energy, resources.values);
  const submit = async () => {
    setSubmitted(true);
    const generation = Object.keys(errors).length === 0 ? parseConstraints(fractional, resources.values) : null;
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
    <form noValidate onSubmit={(event) => { event.preventDefault(); void submit(); }} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3"><ResourceFields gameId={plan.gameId} fractional={fractional} energy={energy} values={resources.values} errors={submitted ? errors : {}} onChange={resources.change} disabled={recalculate.isPending} /></div>
      {recalculate.isError && <p role="alert" className="text-app-detail text-status-danger">{m.race_plan_recalculate_error()}</p>}
      <Button type="submit" variant="app-primary" disabled={recalculate.isPending}>{recalculate.isPending ? m.common_loading() : m.race_plan_recalculate()}</Button>
    </form>
  </section>;
}

type Editor = { plan?: RacePlan; cloneName?: string; draft?: RacePlanInput; baseline?: RacePlanBaseline; sources?: StintSummary[]; original?: RacePlan };

function sourceFuelRate(source: StintSummary, m: RaceStrategyMessages): string {
  const value = source.fuel.value;
  if (value == null) return m.strategy_unavailable();
  return source.fuelUnit === "L" ? m.strategy_rate_litres({ value: value.toFixed(2) }) : m.strategy_rate_points({ value: (value * 100).toFixed(2) });
}

function LatestEvidence({ gameId, sources }: { gameId: GameId; sources: StintSummary[] }) {
  const { m } = useRaceStrategyHost();
  const { carLabel, trackLabel } = useCatalogLabels(gameId);
  const rateText = (value: number | null) => value == null ? m.strategy_unavailable() : m.strategy_rate_points({ value: (value * 100).toFixed(2) });
  return <section aria-label={m.race_plan_latest_evidence()} className="space-y-2 rounded border border-app-border bg-app-surface-alt p-3 text-app-detail">
    <h2 className="font-semibold">{m.race_plan_latest_evidence()}</h2>
    {sources.map((source) => <div key={source.id} className="space-y-1 break-words tabular-nums">
      <p>{new Date(source.endedAt ?? source.startedAt).toLocaleString()} · {m.strategy_stint({ ordinal: source.ordinal })} <span className="text-app-text-muted">· {m.review_session()} {source.sessionId}</span></p>
      <p>{carLabel(source.carId)} / {trackLabel(source.trackId)}</p>
      <p>{m.strategy_average_lap()}: {source.averageLapSeconds?.toFixed(2) ?? m.strategy_unavailable()} s · {m.strategy_fuel_rate()}: {sourceFuelRate(source, m)} · {m.strategy_eligible_laps({ count: source.fuel.eligibleLaps })}</p>
      <p>{source.tires.map((rate, index) => `${["FL", "FR", "RL", "RR"][index]} ${rateText(rate.value)}`).join(" · ")}</p>
      {source.gameId === "lmu" && <p>{m.race_plan_energy_rate({ value: source.virtualEnergy?.value == null ? m.strategy_unavailable() : (source.virtualEnergy.value * 100).toFixed(2) })}</p>}
      {source.compatibility.setupKey == null && <p className="text-app-text-muted">{m.strategy_setup_uncertain()}</p>}
    </div>)}
  </section>;
}

function ConfirmDialog({ open, title, description, confirmLabel, cancelLabel, onConfirm, onOpenChange }: {
  open: boolean; title: string; description: string; confirmLabel: string; cancelLabel: string; onConfirm(): void; onOpenChange(open: boolean): void;
}) {
  const { Button, Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } = useRaceStrategyHost();
  return <Dialog open={open} onOpenChange={(next) => onOpenChange(next)}>
    <DialogContent showCloseButton={false}>
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="app-outline" onClick={() => onOpenChange(false)}>{cancelLabel}</Button>
        <Button variant="app-primary" onClick={onConfirm}>{confirmLabel}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}

function PlanEditor({ editing, gameId, sessionId, saving, onSavingChange, onClose }: { editing: Editor; gameId: GameId; sessionId?: number; saving: boolean; onSavingChange(saving: boolean): void; onClose(): void }) {
  const { m, Button } = useRaceStrategyHost();
  const { original, draft } = editing;
  const [dirty, setDirty] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  return <>
    <Button variant="app-outline" disabled={saving} onClick={() => dirty ? setConfirmingDiscard(true) : onClose()}>{m.race_plan_strategies()}</Button>
    <ConfirmDialog open={confirmingDiscard} title={m.race_plan_discard_title()} description={m.race_plan_discard_description()} confirmLabel={m.race_plan_discard_confirm()} cancelLabel={m.race_plan_keep_editing()} onConfirm={onClose} onOpenChange={setConfirmingDiscard} />
    {original && draft && <p data-testid="recalculation-summary" className="text-app-detail tabular-nums">{m.race_plan_recalculated_summary({ beforeLaps: original.totalLaps, afterLaps: draft.totalLaps, beforeStops: original.stints.length - 1, afterStops: draft.stints.length - 1 })}</p>}
    {editing.sources && <LatestEvidence gameId={gameId} sources={editing.sources} />}
    <RaceStrategyPlanner key={editing.plan?.id ?? "generated"} gameId={gameId} sessionId={sessionId} initialPlan={editing.plan} cloneName={editing.cloneName} initialDraft={draft} initialBaseline={editing.baseline} initialSources={editing.sources} onSavingChange={onSavingChange} onDirtyChange={setDirty} />
  </>;
}

function SavedPlanRow({ plan, carName, trackName, loaded, loadDisabled, deleteDisabled, pending, onOpen, onRecalculate, onDuplicate, onToggleLoaded, onDelete }: {
  plan: RacePlanSummary; carName: string; trackName: string; loaded: boolean; loadDisabled: boolean; deleteDisabled: boolean; pending: boolean;
  onOpen(): void; onRecalculate(): void; onDuplicate(): void; onToggleLoaded(): void; onDelete(): void;
}) {
  const { m, Button } = useRaceStrategyHost();
  return <li className="grid min-w-0 gap-3 p-3 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
    <div className="min-w-0 space-y-1">
      <button type="button" className="max-w-full break-words text-left text-app-subtext font-semibold text-app-text hover:text-app-accent focus-visible:outline-2 focus-visible:outline-app-accent" disabled={pending} onClick={onOpen}>{plan.name}</button>
      <p className="break-words text-app-detail text-app-text-muted">{m.analyse_car_label()}: {carName} · {m.analyse_track_label()}: {trackName}</p>
      <p className="text-app-detail tabular-nums">{m.race_plan_laps({ count: plan.totalLaps })} · {m.race_plan_stints()}: {plan.stintCount} · {m.race_plan_updated({ time: new Date(plan.updatedAt).toLocaleString() })}{loaded && <span className="ml-2 text-app-accent">{m.race_plan_loaded()}</span>}{pending && <span role="status" className="ml-2 text-app-text-muted">{m.common_loading()}</span>}</p>
    </div>
    <div className="flex min-w-0 flex-wrap gap-2" role="group" aria-label={plan.name}>
      <Button variant="app-outline" size="app-sm" disabled={pending} onClick={onRecalculate}>{m.race_plan_recalculate()}</Button>
      <Button variant="app-outline" size="app-sm" disabled={pending} onClick={onDuplicate}>{m.race_plan_duplicate()}</Button>
      <Button variant="app-outline" size="app-sm" disabled={loadDisabled} onClick={onToggleLoaded}>{loaded ? m.race_plan_unload() : m.race_plan_load()}</Button>
      <Button variant="app-ghost" size="app-sm" disabled={deleteDisabled} onClick={onDelete}>{m.race_plan_delete()}</Button>
    </div>
  </li>;
}

function SavedPlans({ gameId, onOpen, onRecalculate, onDuplicate }: { gameId: GameId; onOpen(plan: RacePlan): void; onRecalculate(plan: RacePlan): void; onDuplicate(plan: RacePlan): void }) {
  const { m, Input } = useRaceStrategyHost();
  const plans = useRacePlanSummaries(gameId);
  const active = useActiveRacePlans();
  const activate = useSetActiveRacePlan();
  const remove = useDeleteRacePlan(gameId);
  const fetchPlan = useFetchRacePlan();
  const { carLabel, trackLabel } = useCatalogLabels(gameId);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<RacePlanSummary | null>(null);
  const inFlight = useRef(false);
  const saved = plans.data?.plans ?? [];
  const query = filter.trim().toLowerCase();
  const visible = query ? saved.filter((plan) => [plan.name, carLabel(plan.carId), trackLabel(plan.trackId)].some((text) => text.toLowerCase().includes(query))) : saved;
  const isLoaded = (plan: RacePlanSummary) => active.data?.plans.some((item) => item.gameId === plan.gameId && item.carId === plan.carId && item.trackId === plan.trackId && item.id === plan.id) ?? false;
  const toggleLoaded = (plan: RacePlanSummary) => {
    setError(null);
    activate.mutate({ gameId: plan.gameId, carId: plan.carId, trackId: plan.trackId, planId: isLoaded(plan) ? null : plan.id }, { onError: () => setError(m.race_plan_load_error()) });
  };
  const withFullPlan = async (id: string, use: (plan: RacePlan) => void) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPendingId(id);
    setError(null);
    try {
      use(await fetchPlan(id));
    } catch {
      setError(m.race_plan_open_error());
    } finally {
      inFlight.current = false;
      setPendingId(null);
    }
  };
  const confirmDelete = () => {
    if (!deleting) return;
    const id = deleting.id;
    setDeleting(null);
    setError(null);
    remove.mutate(id, { onError: () => setError(m.race_plan_delete_error()) });
  };
  const loadDisabled = activate.isPending || active.isError || active.isLoading;
  const noPlans = !plans.isLoading && !plans.isError && plans.data?.plans.length === 0;
  return <section aria-label={m.race_plan_saved()} className="space-y-3">
    {plans.isLoading && <p role="status" className="text-app-detail">{m.common_loading()}</p>}
    <RetryAlert when={plans.isError} message={m.race_plan_load_error()} onRetry={() => void plans.refetch()} />
    <RetryAlert when={active.isError} message={m.race_plan_live_error()} onRetry={() => void active.refetch()} />
    {noPlans && <p className="rounded border border-app-border bg-app-surface p-4 text-app-subtext text-app-text-muted">{m.race_plan_empty()}</p>}
    {error && <p role="alert" className="text-app-detail text-status-danger">{error}</p>}
    {saved.length > 0 && <Input type="search" aria-label={m.race_plan_filter_label()} placeholder={m.race_plan_filter_label()} className="w-full max-w-sm bg-app-surface-alt text-app-detail" value={filter} onChange={(event) => setFilter(event.target.value)} />}
    {saved.length > 0 && visible.length === 0 && <p role="status" className="rounded border border-app-border bg-app-surface p-4 text-app-subtext text-app-text-muted">{m.race_plan_filter_empty()}</p>}
    {visible.length > 0 && <div data-testid="saved-strategies-table" className="overflow-hidden rounded border border-app-border bg-app-surface"><ul className="divide-y divide-app-border">
      {visible.map((plan) => <SavedPlanRow key={plan.id} plan={plan} carName={carLabel(plan.carId)} trackName={trackLabel(plan.trackId)} loaded={isLoaded(plan)} loadDisabled={loadDisabled} deleteDisabled={remove.isPending} pending={pendingId === plan.id}
        onOpen={() => void withFullPlan(plan.id, onOpen)} onRecalculate={() => void withFullPlan(plan.id, onRecalculate)} onDuplicate={() => void withFullPlan(plan.id, onDuplicate)} onToggleLoaded={() => toggleLoaded(plan)} onDelete={() => setDeleting(plan)} />)}
    </ul></div>}
    <ConfirmDialog open={deleting != null} title={m.race_plan_delete_confirm_title()} description={m.race_plan_delete_confirm_description({ name: deleting?.name ?? "" })} confirmLabel={m.race_plan_delete()} cancelLabel={m.race_plan_cancel()} onConfirm={confirmDelete} onOpenChange={(open) => { if (!open) setDeleting(null); }} />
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
    <SavedPlans gameId={gameId} onOpen={(plan) => openEditor({ plan })} onRecalculate={(plan) => { setRecalculating(plan); setGenerating(false); }}
      onDuplicate={(plan) => openEditor({ plan, cloneName: m.race_plan_copy_name({ name: plan.name }).slice(0, 120) })} />
  </section>;
}
