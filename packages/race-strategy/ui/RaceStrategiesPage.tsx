import { Link, useBlocker } from "@tanstack/react-router";
import { getGame } from "@raceiq/shared/games/registry";
import { NumberField } from "./NumberField";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { GameId } from "@raceiq/shared/games/ids";
import { estimateRaceLaps, RacePlanGenerationEvidenceResponseSchema, RacePlanGenerationSchema, RacePlanSchema, type RacePlan, type RacePlanBaseline, type RacePlanGeneration, type RacePlanGenerationReadiness, type RacePlanInput, type RacePlanSummary, type RacePlanWeather } from "@raceiq/race-strategy-core/contracts/race-plan";
import { generateRacePlanStints } from "@raceiq/race-strategy-core/contracts/generate-race-plan";
import { planningRate } from "@raceiq/race-strategy-core/contracts/planning-rate";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { getTireCompoundOptions, getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { useRaceStrategyHost } from "./host";
import { racePlanKeys, OptimizeRacePlansResponseSchema, useActiveRacePlans, useDeleteRacePlan, useFetchRacePlan, useRacePlanSummaries, useRecalculateRacePlan, useSetActiveRacePlan } from "./race-plans";
import type { RankedPlan } from "@raceiq/race-strategy-core/contracts/race-time-strategy";
import { plannerMessages } from "./planner-messages";
import { PaceEvidencePanel } from "./PaceEvidencePanel";
import { useLiveSessionId } from "./live-session";
import { RaceStrategyPlanner, useStableOptions } from "./RaceStrategyPlanner";
import { useCatalogLabels } from "./catalog-labels";
import { aggregateRacePlanEvidence } from "@raceiq/race-strategy-core/contracts/race-plan-evidence";
import { reportsTireCompounds } from "@raceiq/race-strategy-core/contracts/race-rules";
import { compoundLabel, formatLapSeconds, useStrategyFormat } from "./strategy-format";
import { liveMessages } from "./live-messages";
import { PlanPreview } from "./PlanPreview";
import { GenerationReadinessPanel } from "./GenerationReadinessPanel";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";
import type { TireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";

const fieldClass = "mt-1 w-full border border-app-border-input bg-app-bg text-app-detail text-app-text";

type ResourceField = "capacity" | "reserve" | "energyReserve" | "margin";
type ResourceValues = Record<ResourceField, string>;
type ResourceErrors = Partial<Record<ResourceField, string>>;

function FieldError({ id, message }: { id: string; message?: string }) {
  return message ? <p id={id} role="alert" className="mt-1 text-app-detail text-status-danger">{message}</p> : null;
}

function invalidProps(id: string, message?: string) {
  return message ? { "aria-invalid": true as const, "aria-describedby": id } : {};
}

export function ResourceFields({ fractional, energy, values, errors, onChange, disabled }: {
  fractional: boolean; energy: boolean; values: ResourceValues; errors: ResourceErrors;
  onChange(field: ResourceField, value: string): void; disabled?: boolean;
}) {
  const { m, Input } = useRaceStrategyHost();
  const uid = useId();
  const errorId = (field: ResourceField) => `${uid}-${field}-error`;
  return <>
    <div className="min-w-0"><label className="block text-app-detail">{m.race_plan_capacity()} ({fractional ? "%" : "L"})<Input required className={fieldClass} type="number" min={0.001} max={fractional ? 100 : undefined} step="any" value={values.capacity} disabled={disabled} {...invalidProps(errorId("capacity"), errors.capacity)} onChange={(event) => onChange("capacity", event.target.value)} /></label><FieldError id={errorId("capacity")} message={errors.capacity} /></div>
    <div className="min-w-0"><label className="block text-app-detail">{m.race_plan_reserve()} ({fractional ? "%" : "L"})<Input required className={fieldClass} type="number" min={0} max={fractional ? 100 : undefined} step="any" value={values.reserve} disabled={disabled} {...invalidProps(errorId("reserve"), errors.reserve)} onChange={(event) => onChange("reserve", event.target.value)} /></label><FieldError id={errorId("reserve")} message={errors.reserve} /></div>
    {energy && <div className="min-w-0"><label className="block text-app-detail">{m.race_plan_energy_reserve()} (%)<Input required className={fieldClass} type="number" min={0} max={99.99} step="any" value={values.energyReserve} disabled={disabled} {...invalidProps(errorId("energyReserve"), errors.energyReserve)} onChange={(event) => onChange("energyReserve", event.target.value)} /></label><FieldError id={errorId("energyReserve")} message={errors.energyReserve} /></div>}
    <div className="min-w-0"><label className="block text-app-detail">{m.race_plan_safety_margin()}<Input required className={fieldClass} type="number" min={0} max={50} step="any" value={values.margin} disabled={disabled} {...invalidProps(errorId("margin"), errors.margin)} onChange={(event) => onChange("margin", event.target.value)} /></label><FieldError id={errorId("margin")} message={errors.margin} /></div>
  </>;
}

function numberOrNaN(value: string) {
  return value.trim() === "" ? Number.NaN : Number(value);
}

function isFiniteInRange(value: number, min: number, max: number) {
  return Number.isFinite(value) && value >= min && value <= max;
}

function reserveError(m: RaceStrategyMessages, reserve: number, capacity: number, capacityValid: boolean) {
  if (!isFiniteInRange(reserve, 0, Number.POSITIVE_INFINITY)) return m.race_plan_error_reserve_invalid();
  return capacityValid && reserve >= capacity ? m.race_plan_error_reserve_too_high() : undefined;
}

function resourceErrors(m: RaceStrategyMessages, fractional: boolean, energy: boolean, values: ResourceValues): ResourceErrors {
  const capacity = numberOrNaN(values.capacity);
  const capacityValid = isFiniteInRange(capacity, Number.MIN_VALUE, fractional ? 100 : Number.POSITIVE_INFINITY);
  const margin = values.margin.trim() === "" ? 0 : Number(values.margin);
  const entries: [ResourceField, string | undefined][] = [
    ["capacity", capacityValid ? undefined : m.race_plan_error_capacity_invalid()],
    ["reserve", reserveError(m, numberOrNaN(values.reserve), capacity, capacityValid)],
    ["energyReserve", energy && !isFiniteInRange(numberOrNaN(values.energyReserve), 0, 99.99) ? m.race_plan_error_energy_reserve_invalid() : undefined],
    ["margin", isFiniteInRange(margin, 0, 50) ? undefined : m.race_plan_error_safety_margin_invalid()],
  ];
  return Object.fromEntries(entries.filter(([, message]) => message !== undefined)) as ResourceErrors;
}

function parseConstraints(fractional: boolean, values: ResourceValues): RacePlanGeneration | null {
  const { capacity, reserve, energyReserve, margin } = values;
  if (!capacity.trim() || !reserve.trim() || !energyReserve.trim()) return null;
  const factor = fractional ? 100 : 1;
  const parsed = RacePlanGenerationSchema.safeParse({ fuelCapacity: Number(capacity) / factor, fuelReserve: Number(reserve) / factor, energyReserveFraction: Number(energyReserve) / 100, safetyMarginFraction: (margin.trim() === "" ? 0 : Number(margin)) / 100 });
  return parsed.success && (!fractional || parsed.data.fuelCapacity <= 1) ? parsed.data : null;
}

export function marginFraction(margin: string) {
  const value = margin.trim() === "" ? 0 : Number(margin) / 100;
  return Number.isFinite(value) && value >= 0 && value <= 0.5 ? value : 0;
}

export function useResourceValues(defaults: ResourceValues) {
  const [typed, setTyped] = useState<Partial<ResourceValues>>({});
  const values: ResourceValues = { ...defaults, ...typed };
  const change = (field: ResourceField, value: string) => setTyped((current) => ({ ...current, [field]: value }));
  const clearCapacity = () => setTyped(({ capacity: _capacity, ...rest }) => rest);
  return { values, change, clearCapacity };
}

/** Tank capacity from live telemetry, only when it describes the selected game, car and track. */
export function useLiveCapacity(gameId: GameId, carId: string, trackId: string, fractional: boolean): string | null {
  const { useTelemetryState } = useRaceStrategyHost();
  const capacity = useTelemetryState((state) => {
    const view = state.telemetryView;
    return view && view.simulator === gameId && view.identity.carId === carId && view.identity.trackId === trackId ? view.fuel.capacity : null;
  });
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
  return <div className="space-y-2 border-l-2 border-app-accent/60 pl-3 text-app-detail text-app-text-muted" data-testid="generation-evidence">
    <p className="font-semibold text-app-text">{carLabel(source.carId)} / {trackLabel(source.trackId)} <span className="font-normal text-app-text-muted">· {m.race_plan_sources_count({ count: new Set(source.sources.map((item) => item.sessionId)).size })}</span></p>
    <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
      <p>{m.strategy_completed_laps({ count: source.sources.reduce((total, item) => total + item.completedLaps, 0) })}</p>
      <p>{m.strategy_fuel_rate()} · {strategyRateText(source.fuel)} · {m.strategy_eligible_laps({ count: source.fuel.eligibleLaps })}</p>
      <p>{m.race_plan_planning_rate()} · {plannedText}</p>
      {gameId === "lmu" && <p>{m.race_plan_energy_rate({ value: energy == null ? m.strategy_unavailable() : (energy * 100).toFixed(2) })}</p>}
    </div>
    <div className="grid gap-x-4 gap-y-0.5 sm:grid-cols-2">
      {source.tires.map((rate, index) => <p key={index}><span className="text-app-text-secondary">{["FL", "FR", "RL", "RR"][index]}</span> · {strategyRateText(rate)} · {m.strategy_eligible_laps({ count: rate.eligibleLaps })} · {compoundLabel(source.compounds[index] ?? (reportsTireCompounds(gameId) ? null : "default"), m)}</p>)}
    </div>
    <ul className="space-y-0.5" aria-label={m.race_plan_sources_label()}>{source.sources.map((item) => <li key={`${item.sessionId}:${item.id}`}><Link className="text-app-text-secondary underline decoration-app-border underline-offset-2 hover:text-app-accent" to="/$gameid/sessions/$sessionId/analyse/debrief" params={{ gameid: getGame(gameId).routePrefix, sessionId: String(item.sessionId) }} hash={`stint-${encodeURIComponent(item.id)}`}>{new Date(item.endedAt ?? item.startedAt).toLocaleDateString()} <span className="text-app-text-muted">· {m.review_session()} {item.sessionId}</span> · {m.strategy_eligible_laps({ count: item.fuel.eligibleLaps })}</Link></li>)}</ul>
  </div>;
}

function WeatherNote({ weather, source }: { weather: RacePlanWeather; source: RacePlanBaseline | null }) {
  const { m } = useRaceStrategyHost();
  if (weather !== "any" || !source) return null;
  if (source.weather === "unknown") return <p role="status">{m.race_plan_weather_unknown()}</p>;
  return <p role="status">{m.race_plan_weather()}: {source.weather === "dry" ? m.race_plan_weather_dry() : m.race_plan_weather_wet()}</p>;
}

export function RaceLengthField({ mode, laps, minutes, onLaps, onMinutes, error }: { mode: "laps" | "time"; laps: number | null; minutes: number | null; onLaps(value: number | null): void; onMinutes(value: number | null): void; error?: string }) {
  const { m } = useRaceStrategyHost();
  const errorId = `${useId()}-length-error`;
  const invalid = invalidProps(errorId, error);
  return <div className="min-w-0">
    {mode === "laps"
      ? <NumberField label={m.race_plan_total_laps()} labelClassName="block text-app-detail" className={fieldClass} integer min={1} max={10000} value={laps} {...invalid} onCommit={onLaps} onClear={() => onLaps(null)} />
      : <NumberField label={m.race_plan_duration_minutes()} labelClassName="block text-app-detail" className={fieldClass} min={0.01} max={10080} value={minutes} {...invalid} onCommit={onMinutes} onClear={() => onMinutes(null)} />}
    <FieldError id={errorId} message={error} />
  </div>;
}

export interface GeneratorForm {
  name: string; mode: "laps" | "time"; minutes: number | null; totalLaps: number | null; weather: RacePlanWeather;
  values: ResourceValues;
}

export type GeneratorErrors = ResourceErrors & { name?: string; evidence?: string; length?: string };

export function generatorErrors(m: RaceStrategyMessages, source: RacePlanBaseline | null, form: GeneratorForm, energy: boolean): GeneratorErrors {
  const errors: GeneratorErrors = {};
  const name = form.name.trim();
  if (!name) errors.name = m.race_plan_error_name_required();
  else if (name.length > 120) errors.name = m.race_plan_error_name_long({ max: 120 });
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
  const raceLength: RacePlanInput["raceLength"] = form.mode === "time" ? { mode: "time", durationSeconds: (form.minutes ?? 0) * 60, averageLapSeconds: source.averageLapSeconds! } : { mode: "laps" };
  return { name: form.name.trim(), gameId, carId: source.carId, trackId: source.trackId, pi: source.pi, totalLaps, raceLength,
    fuelUnit: source.fuelUnit, weather: form.weather, notes: "", generation, stints };
}

export function useGenerationEvidence(gameId: GameId, carId: string, trackId: string, weather: RacePlanWeather, sessionId: number | null) {
  const { api } = useRaceStrategyHost();
  return useQuery({
    queryKey: ["race-plan-generation-evidence", gameId, trackId, carId, weather, sessionId],
    enabled: !!trackId && !!carId,
    queryFn: async ({ signal }) => RacePlanGenerationEvidenceResponseSchema.parse(await api.generationEvidence({ gameId, carId, trackId, weather, ...(sessionId == null ? {} : { sessionId }) }, signal)),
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

function GeneratorStatus({ gameId, weather, source, readiness, loading, missingEvidence, missingEvidenceId, mode, totalLaps, safetyMarginFraction, evidenceErrorId, evidenceError, fitError, fitErrorId }: {
  gameId: GameId; weather: RacePlanWeather; source: RacePlanBaseline | null; readiness: RacePlanGenerationReadiness | null; loading: boolean; missingEvidence: boolean; mode: "laps" | "time"; totalLaps: number | null;
  safetyMarginFraction: number; evidenceErrorId: string; missingEvidenceId: string; evidenceError?: string; fitError?: string; fitErrorId: string;
}) {
  const { m } = useRaceStrategyHost();
  const estimate = () => totalLaps == null ? m.race_plan_time_unavailable() : m.race_plan_time_estimate_lap({ laps: totalLaps, lap: formatLapSeconds(source!.averageLapSeconds!) });
  return <>
    <WeatherNote weather={weather} source={source} />
    {loading && <p role="status">{m.common_loading()}</p>}
    {evidenceError && <p id={evidenceErrorId} role="alert" className="text-app-detail text-status-danger">{evidenceError}</p>}
    {readiness && (missingEvidence || readiness.missing.length > 0) && <div id={missingEvidenceId}><GenerationReadinessPanel gameId={gameId} readiness={readiness} ready={!!source} /></div>}
    {source && <GenerationEvidence gameId={gameId} source={source} safetyMarginFraction={safetyMarginFraction} />}
    {mode === "time" && <p role="status" className="text-app-detail tabular-nums">{estimate()}</p>}
    <FieldError id={fitErrorId} message={fitError} />
  </>;
}

export function useGeneratorForm() {
  const [name, setName] = useState("");
  const [mode, setMode] = useState<"laps" | "time">("laps");
  const [laps, setLaps] = useState<number | null>(20);
  const [minutes, setMinutes] = useState<number | null>(60);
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

function clearsCapacity(patch: Partial<Conditions>, carId: string, trackId: string) {
  const carChanged = patch.carId != null && patch.carId !== carId;
  const trackChanged = patch.trackId != null && patch.trackId !== trackId;
  return carChanged || trackChanged;
}

type GeneratorFieldsProps = {
  catalog: ReturnType<typeof useCatalogLabels>; conditions: Conditions; form: ReturnType<typeof useGeneratorForm>;
  resources: ReturnType<typeof useResourceValues>; shown: GeneratorErrors; nameErrorId: string;
  fractional: boolean; energy: boolean; disabledResources: boolean;
  onSelect(patch: Partial<Conditions>): void; onWeather(weather: RacePlanWeather): void;
};

function GeneratorFields({ catalog, conditions, form, resources, shown, nameErrorId, fractional, energy, disabledResources, onSelect, onWeather }: GeneratorFieldsProps) {
  const { m, Input, Select, SearchSelect } = useRaceStrategyHost();
  const { trackId, carId, weather } = conditions;
  const { name, mode, minutes } = form;
  const trackOptions = useStableOptions(catalog.tracks.map((id) => ({ value: id, label: catalog.trackLabel(id) })));
  const carOptions = useStableOptions(catalog.cars.map((id) => ({ value: id, label: catalog.carLabel(id) })));
  return <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
    <div className="min-w-0"><label className="block text-app-detail">{m.race_plan_name()}<Input required className={fieldClass} value={name} {...invalidProps(nameErrorId, shown.name)} onChange={(event) => form.setName(event.target.value)} /></label><FieldError id={nameErrorId} message={shown.name} /></div>
    <label className="min-w-0 text-app-detail">{m.analyse_track_label()}<SearchSelect ariaLabel={m.analyse_track_label()} placeholder={m.race_plan_select_track()} className={fieldClass} value={trackId} onChange={(value) => onSelect({ trackId: value })} options={trackOptions} /></label>
    <label className="min-w-0 text-app-detail">{m.analyse_car_label()}<SearchSelect ariaLabel={m.analyse_car_label()} placeholder={m.race_plan_select_car()} className={fieldClass} value={carId} onChange={(value) => onSelect({ carId: value })} options={carOptions} /></label>
    <label className="min-w-0 text-app-detail">{m.race_plan_weather()}<Select aria-label={m.race_plan_weather()} className={fieldClass} value={weather} onChange={(event) => onWeather(event.target.value as RacePlanWeather)}><option value="any">{m.race_plan_weather_any()}</option><option value="dry">{m.race_plan_weather_dry()}</option><option value="wet">{m.race_plan_weather_wet()}</option></Select></label>
    <label className="min-w-0 text-app-detail">{m.race_plan_length_mode()}<Select aria-label={m.race_plan_length_mode()} className={fieldClass} value={mode} onChange={(event) => form.setMode(event.target.value as "laps" | "time")}><option value="laps">{m.label_laps()}</option><option value="time">{m.race_plan_time()}</option></Select></label>
    <RaceLengthField mode={mode} laps={form.laps} minutes={minutes} onLaps={form.setLaps} onMinutes={form.setMinutes} error={shown.length} />
    <ResourceFields fractional={fractional} energy={energy} values={resources.values} errors={shown} onChange={resources.change} disabled={disabledResources} />
  </div>;
}

export function generatorTotalLaps(form: { mode: "laps" | "time"; minutes: number | null; laps: number | null }, source: RacePlanBaseline | null) {
  if (form.mode === "laps") return form.laps;
  return form.minutes == null ? null : estimateRaceLaps(form.minutes * 60, source?.averageLapSeconds ?? 0);
}

type GeneratorSubmissionArgs = {
  gameId: GameId; sessionId?: number; source: RacePlanBaseline | null; fractional: boolean; generatorForm: GeneratorForm;
  form: ReturnType<typeof useGeneratorForm>; errors: GeneratorErrors; inputsKey: string; minPitStops?: number; maxPitStops?: number; pitLimitError?: string; startingCompound?: string;
  onGenerate(input: RacePlanInput, baseline: RacePlanBaseline, options: RankedPlan[], optionIndex: number): void;
};

export function useGeneratorSubmission({ gameId, sessionId, source, fractional, generatorForm, form, errors, inputsKey, minPitStops, maxPitStops, pitLimitError, startingCompound, onGenerate }: GeneratorSubmissionArgs) {
  const { m, api, useSettings } = useRaceStrategyHost();
  const { displaySettings } = useSettings();
  const pm = plannerMessages(m);
  const liveSessionId = useLiveSessionId(sessionId ?? null);
  const [optimizing, setOptimizing] = useState(false);
  const [optimizeError, setOptimizeError] = useState<string | null>(null);
  const thresholds = (compound: string) => getTireThresholds(displaySettings.tireThresholdOverrides ?? {}, gameId, compound);
  const generate = () => {
    form.setSubmitted(true);
    setOptimizeError(null);
    const generation = parseConstraints(fractional, generatorForm.values);
    if (Object.keys(errors).length > 0 || !source || !generation || pitLimitError || optimizing) return;
    const generated = generatedDraft(gameId, source, generatorForm, generation, thresholds);
    if (!generated) { form.setNoFitKey(inputsKey); return; }
    const input: RacePlanInput = { ...generated, ...(minPitStops == null ? {} : { minPitStops }), ...(maxPitStops == null ? {} : { maxPitStops }), ...(startingCompound ? { startingCompound } : {}) };
    setOptimizing(true);
    void (async () => {
      try {
        const result = await api.optimizeRacePlan(gameId, { input, sessionId: liveSessionId ?? undefined });
        if (!result.ok) {
          setOptimizeError(result.body?.limit === "maxPitStops"
            ? pm.race_plan_error_max_pit_stops()
            : result.body?.field === "minPitStops" && result.body.error?.toLowerCase().includes("minimum")
              ? pm.race_plan_error_min_above_max()
              : result.body?.error ?? pm.race_plan_optimize_failed());
          return;
        }
        const parsed = OptimizeRacePlansResponseSchema.safeParse(result.data);
        if (!parsed.success || parsed.data.plans.length === 0) { setOptimizeError(pm.race_plan_optimize_failed()); return; }
        const recommended = parsed.data.plans.findIndex((plan) => plan.tags.includes("recommended"));
        onGenerate(input, source, parsed.data.plans, recommended >= 0 ? recommended : 0);
      } catch {
        setOptimizeError(pm.race_plan_optimize_failed());
      } finally {
        setOptimizing(false);
      }
    })();
  };
  const shown = form.submitted ? errors : {};
  const fitError = form.noFitKey === inputsKey ? m.race_plan_error_no_fit() : undefined;
  return { generate, shown, fitError, optimizing, optimizeError };
}

function StrategyGenerator({ gameId, sessionId, examplePlan, onGenerate }: { gameId: GameId; sessionId?: number; examplePlan?: RacePlan | null; onGenerate(input: RacePlanInput, baseline: RacePlanBaseline, options: RankedPlan[], optionIndex: number): void }) {
  const { m, Button, Input, Select, useSettings } = useRaceStrategyHost();
  const pm = plannerMessages(m);
  const [minPitStopsText, setMinPitStopsText] = useState(gameId === "f1-2025" ? "1" : "");
  const [startingCompound, setStartingCompound] = useState("");
  const compoundOptions = reportsTireCompounds(gameId) ? getTireCompoundOptions(gameId).filter((compound) => compound !== "default") : [];
  const [maxPitStopsText, setMaxPitStopsText] = useState("");
  const { displaySettings } = useSettings();
  const catalog = useCatalogLabels(gameId);
  const seedSession = sessionId == null ? undefined : catalog.sessions.data?.find((session) => session.id === sessionId && session.ownership === "mine");
  const { conditions, changeConditions } = useGeneratorConditions(seedSession ?? catalog.latest);
  const { trackId, carId, weather } = conditions;
  const liveSessionId = useLiveSessionId(sessionId ?? null);
  const evidence = useGenerationEvidence(gameId, carId, trackId, weather, liveSessionId);
  const source = evidence.data?.baseline ?? null;
  const fractional = source?.fuelUnit === "tankFraction";
  const livePrefill = useLiveCapacity(gameId, carId, trackId, fractional);
  const form = useGeneratorForm();
  const { name, mode, minutes } = form;
  const resources = useResourceValues({ capacity: livePrefill ?? "", reserve: "0", energyReserve: "0", margin: "3" });
  const selectConditions = (patch: Partial<Conditions>) => {
    if (clearsCapacity(patch, carId, trackId)) resources.clearCapacity();
    changeConditions(patch);
  };
  const energy = gameId === "lmu";
  const totalLaps = generatorTotalLaps(form, source);
  const uid = useId();
  const nameErrorId = `${uid}-name-error`;
  const fitErrorId = `${uid}-fit-error`;
  const evidenceErrorId = `${uid}-evidence-error`;
  const noEvidenceId = `${uid}-no-evidence`;
  const generatorForm: GeneratorForm = { name, mode, minutes, totalLaps, weather, values: resources.values };
  const errors = generatorErrors(m, source, generatorForm, energy);
  const inputsKey = JSON.stringify([trackId, carId, weather, name, mode, minutes, totalLaps, resources.values, minPitStopsText, maxPitStopsText, startingCompound]);
  const parsePitLimit = (text: string): number | undefined | null => {
    const trimmed = text.trim();
    if (trimmed === "") return undefined;
    if (!/^\d+$/.test(trimmed)) return null;
    const value = Number(trimmed);
    return Number.isInteger(value) && value >= 0 && value <= 10000 ? value : null;
  };
  const parsedMin = parsePitLimit(minPitStopsText);
  const parsedMax = parsePitLimit(maxPitStopsText);
  const minPitStops = typeof parsedMin === "number" ? parsedMin : undefined;
  const maxPitStops = typeof parsedMax === "number" ? parsedMax : undefined;
  const pitLimitError = parsedMin === null || parsedMax === null
    ? pm.race_plan_error_pit_stops_invalid()
    : minPitStops != null && maxPitStops != null && minPitStops > maxPitStops
      ? pm.race_plan_error_min_above_max()
      : undefined;
  const { generate, shown, fitError, optimizing, optimizeError } = useGeneratorSubmission({
    gameId, sessionId, source, fractional, generatorForm, form, errors, inputsKey, minPitStops, maxPitStops, pitLimitError, startingCompound, onGenerate,
  });
  const selected = !!trackId && !!carId;
  const { loading, blocked, missingEvidence } = generatorReadiness(catalog, evidence, selected, source);
  const thresholds = (compound: string) => getTireThresholds(displaySettings.tireThresholdOverrides ?? {}, gameId, compound);
  const previewPlan = (() => {
    if (source && totalLaps != null) {
      const generation = parseConstraints(fractional, resources.values);
      if (generation) {
        const draft = generatedDraft(gameId, source, { name: name.trim(), mode, minutes, totalLaps, weather, values: resources.values }, generation, thresholds);
        if (draft) return draft;
      }
    }
    return examplePlan ?? null;
  })();
  return <section data-testid="race-strategy-generator" className="min-w-0 rounded-2xl border border-app-border bg-app-bg p-4 sm:p-5">
    <div className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
      <div className="min-w-0 space-y-4">
        <div className="flex items-start gap-3">
          <span aria-hidden="true" className="mt-1 h-5 w-0.5 shrink-0 rounded-full bg-app-accent" />
          <div><h2 className="text-app-heading font-semibold tracking-tight">{m.race_plan_generate()}</h2></div>
        </div>
        <p className="max-w-prose text-app-subtext text-app-text-muted">{m.race_plan_generate_help()}</p>
        <GeneratorAlerts gameId={gameId} catalog={catalog} evidence={evidence} />
        <form noValidate onSubmit={(event) => { event.preventDefault(); generate(); }} className="space-y-4">
          <GeneratorFields catalog={catalog} conditions={conditions} form={form} resources={resources} shown={shown} nameErrorId={nameErrorId} fractional={fractional} energy={energy} disabledResources={!source} onSelect={selectConditions} onWeather={(next) => changeConditions({ weather: next })} />
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <label className="min-w-0 text-app-detail">{pm.race_plan_min_pit_stops()}<Input className={fieldClass} type="number" min={0} max={10000} step={1} value={minPitStopsText} aria-invalid={pitLimitError ? true : undefined} onChange={(event) => setMinPitStopsText(event.target.value)} /></label>
            <label className="min-w-0 text-app-detail">{pm.race_plan_max_pit_stops()}<Input className={fieldClass} type="number" min={0} max={10000} step={1} value={maxPitStopsText} aria-invalid={pitLimitError ? true : undefined} onChange={(event) => setMaxPitStopsText(event.target.value)} /></label>
          </div>
          {compoundOptions.length > 0 && <label className="block min-w-0 text-app-detail sm:max-w-[50%]">{pm.race_plan_starting_compound()}<Select aria-label={pm.race_plan_starting_compound()} className={fieldClass} value={startingCompound} onChange={(event) => setStartingCompound(event.target.value)}><option value="">{pm.race_plan_starting_compound_auto()}</option>{compoundOptions.map((compound) => <option key={compound} value={compound}>{compoundLabel(compound, m)}</option>)}</Select></label>}
          {pitLimitError && <p role="alert" data-testid="pit-stop-limit-error" className="text-app-detail text-status-danger">{pitLimitError}</p>}
          {optimizeError && <p role="alert" data-testid="optimize-error" className="text-app-detail text-status-danger">{optimizeError}</p>}
          <GeneratorStatus gameId={gameId} weather={weather} source={source} readiness={evidence.data?.readiness ?? null} loading={loading} missingEvidence={missingEvidence} missingEvidenceId={noEvidenceId} mode={mode} totalLaps={totalLaps} safetyMarginFraction={marginFraction(resources.values.margin)} evidenceErrorId={evidenceErrorId} evidenceError={shown.evidence} fitError={fitError} fitErrorId={fitErrorId} />
          <Button variant="app-primary" type="submit" className="max-sm:min-h-11" disabled={blocked || optimizing || !!pitLimitError} aria-describedby={fitError ? fitErrorId : missingEvidence ? noEvidenceId : undefined}>{optimizing ? m.common_loading() : m.race_plan_generate()}</Button>
        </form>
      </div>
      <aside className="min-w-0 space-y-4">
        {source && <PaceEvidencePanel gameId={gameId} carId={carId} trackId={trackId} pi={source.pi} />}
        {previewPlan ? <PlanPreview plan={previewPlan} baseline={source} /> : <div className="flex min-h-64 items-center justify-center rounded-2xl border border-dashed border-app-border p-6 text-center text-app-subtext text-app-text-muted">{m.race_plan_empty()}</div>}
      </aside>
    </div>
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
  return <section data-testid="race-strategy-recalculator" className="space-y-3 rounded-2xl border border-app-border bg-app-bg p-4 sm:p-5">
    <h2 className="text-app-heading font-semibold tracking-tight">{m.race_plan_recalculate()} · {plan.name}</h2>
    <p className="max-w-prose text-app-subtext text-app-text-muted">{m.race_plan_recalculate_help()}</p>
    {plan.gameId === "lmu" && <p className="max-w-prose text-app-detail text-app-text-muted">{m.race_plan_energy_assumption()}</p>}
    <form noValidate onSubmit={(event) => { event.preventDefault(); void submit(); }} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3"><ResourceFields fractional={fractional} energy={energy} values={resources.values} errors={submitted ? errors : {}} onChange={resources.change} disabled={recalculate.isPending} /></div>
      {recalculate.isError && <p role="alert" className="text-app-detail text-status-danger">{m.race_plan_recalculate_error()}</p>}
      <Button type="submit" variant="app-primary" className="max-sm:min-h-11" disabled={recalculate.isPending}>{recalculate.isPending ? m.common_loading() : m.race_plan_recalculate()}</Button>
    </form>
  </section>;
}

export type Editor = { plan?: RacePlan; cloneName?: string; draft?: RacePlanInput; baseline?: RacePlanBaseline; sources?: StintSummary[]; original?: RacePlan; options?: RankedPlan[]; optionIndex?: number };

function sourceFuelRate(source: StintSummary, m: RaceStrategyMessages): string {
  const value = source.fuel.value;
  if (value == null) return m.strategy_unavailable();
  return source.fuelUnit === "L" ? m.strategy_rate_litres({ value: value.toFixed(2) }) : m.strategy_rate_points({ value: (value * 100).toFixed(2) });
}

function LatestEvidence({ gameId, sources }: { gameId: GameId; sources: StintSummary[] }) {
  const { m } = useRaceStrategyHost();
  const { carLabel, trackLabel } = useCatalogLabels(gameId);
  const rateText = (value: number | null) => value == null ? m.strategy_unavailable() : m.strategy_rate_points({ value: (value * 100).toFixed(2) });
  return <section aria-label={m.race_plan_latest_evidence()} className="space-y-2 border-l-2 border-app-accent/60 pl-3 text-app-detail">
    <h2 className="font-semibold">{m.race_plan_latest_evidence()}</h2>
    {sources.map((source) => <div key={source.id} className="space-y-1 break-words tabular-nums">
      <p>{new Date(source.endedAt ?? source.startedAt).toLocaleString()} · {m.strategy_stint({ ordinal: source.ordinal })} <span className="text-app-text-muted">· {m.review_session()} {source.sessionId}</span></p>
      <p>{carLabel(source.carId)} / {trackLabel(source.trackId)}</p>
      <p>{m.strategy_average_lap()}: {source.averageLapSeconds == null ? m.strategy_unavailable() : formatLapSeconds(source.averageLapSeconds)} · {m.strategy_fuel_rate()}: {sourceFuelRate(source, m)} · {m.strategy_eligible_laps({ count: source.fuel.eligibleLaps })}</p>
      <p>{source.tires.map((rate, index) => `${["FL", "FR", "RL", "RR"][index]} ${rateText(rate.value)}`).join(" · ")}</p>
      {source.gameId === "lmu" && <p>{m.race_plan_energy_rate({ value: source.virtualEnergy?.value == null ? m.strategy_unavailable() : (source.virtualEnergy.value * 100).toFixed(2) })}</p>}
      {source.compatibility.setupKey == null && <p className="text-app-text-muted">{m.strategy_setup_uncertain()}</p>}
    </div>)}
  </section>;
}

export function ConfirmDialog({ open, title, description, confirmLabel, cancelLabel, destructive = false, onConfirm, onOpenChange }: {
  open: boolean; title: string; description: string; confirmLabel: string; cancelLabel: string; destructive?: boolean; onConfirm(): void; onOpenChange(open: boolean): void;
}) {
  const { Button, Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } = useRaceStrategyHost();
  return <Dialog open={open} onOpenChange={(next) => onOpenChange(next)}>
    <DialogContent showCloseButton={false}>
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="app-outline" onClick={() => onOpenChange(false)}>{cancelLabel}</Button>
        <Button variant={destructive ? "app-danger" : "app-outline"} onClick={onConfirm}>{confirmLabel}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}

export function PlanEditor({ editing, gameId, sessionId, saving, backLabel, onSavingChange, onDirtyChange, onClose }: { editing: Editor; gameId: GameId; sessionId?: number; saving: boolean; backLabel?: string; onSavingChange(saving: boolean): void; onDirtyChange?(dirty: boolean): void; onClose(): void }) {
  const { m, Button } = useRaceStrategyHost();
  const { original, draft } = editing;
  const [dirty, setDirtyState] = useState(false);
  const setDirty = (next: boolean) => { setDirtyState(next); onDirtyChange?.(next); };
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const blocker = useBlocker({ shouldBlockFn: () => dirty, enableBeforeUnload: () => dirty, withResolver: true });
  return <>
    <Button variant="app-outline" className="max-sm:min-h-11" disabled={saving} onClick={() => dirty ? setConfirmingDiscard(true) : onClose()}><svg aria-hidden="true" className="size-4 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M10 3 5 8l5 5" /></svg>{backLabel ?? m.race_plan_back_to_strategies()}</Button>
    <ConfirmDialog open={confirmingDiscard} title={m.race_plan_discard_title()} description={m.race_plan_discard_description()} confirmLabel={m.race_plan_discard_confirm()} cancelLabel={m.race_plan_keep_editing()} onConfirm={onClose} onOpenChange={setConfirmingDiscard} />
    <ConfirmDialog open={blocker.status === "blocked"} title={m.race_plan_discard_title()} description={m.race_plan_discard_description()} confirmLabel={m.race_plan_discard_confirm()} cancelLabel={m.race_plan_keep_editing()} onConfirm={() => blocker.proceed?.()} onOpenChange={(open) => { if (!open) blocker.reset?.(); }} />
    {original && draft && <p data-testid="recalculation-summary" className="text-app-detail tabular-nums">{m.race_plan_recalculated_summary({ beforeLaps: original.totalLaps, afterLaps: draft.totalLaps, beforeStops: original.stints.length - 1, afterStops: draft.stints.length - 1 })}</p>}
    {editing.sources && <LatestEvidence gameId={gameId} sources={editing.sources} />}
    <RaceStrategyPlanner key={editing.plan?.id ?? "generated"} gameId={gameId} sessionId={sessionId} initialPlan={editing.plan} cloneName={editing.cloneName} initialDraft={draft} initialBaseline={editing.baseline} initialSources={editing.sources} initialOptions={editing.options} initialOptionIndex={editing.optionIndex} onSavingChange={onSavingChange} onDirtyChange={setDirty} />
  </>;
}

type PlanSummaryWithOrigin = RacePlanSummary & { derivedFrom?: { lap: number } | null };

function SavedPlanRow({ plan, carName, trackName, loaded, loadDisabled, deleteDisabled, pending, derivedFrom, onOpen, onRecalculate, onDuplicate, onToggleLoaded, onDelete }: {
  plan: RacePlanSummary; derivedFrom?: { lap: number } | null; carName: string; trackName: string; loaded: boolean; loadDisabled: boolean; deleteDisabled: boolean; pending: boolean;
  onOpen(): void; onRecalculate(): void; onDuplicate(): void; onToggleLoaded(): void; onDelete(): void;
}) {
  const { m, Button, DropdownMenu } = useRaceStrategyHost();
  const lm = liveMessages(m);
  return <li className="grid min-w-0 gap-3 p-3 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
    <div className="min-w-0 space-y-1">
      <button type="button" className="max-w-full break-words text-left text-app-subtext font-semibold text-app-text hover:text-app-accent focus-visible:outline-2 focus-visible:outline-app-accent max-sm:min-h-11" disabled={pending} onClick={onOpen}>{plan.name}</button>
      <p className="break-words text-app-detail text-app-text-muted">{m.analyse_car_label()}: {carName} · {m.analyse_track_label()}: {trackName}</p>
      {derivedFrom && <p data-testid="plan-created-live" className="text-app-detail text-app-text-muted">{lm.race_plan_created_live()} · {lm.race_plan_created_live_detail({ lap: derivedFrom.lap })}</p>}
      <p className="text-app-detail tabular-nums">{m.race_plan_laps({ count: plan.totalLaps })} · {m.race_plan_stints()}: {plan.stintCount} · {m.race_plan_updated({ time: new Date(plan.updatedAt).toLocaleString() })}{pending && <span role="status" className="ml-2 text-app-text-muted">{m.common_loading()}</span>}</p>
    </div>
    <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label={plan.name}>
      {loaded && <span className="rounded-full border border-app-accent px-2 py-0.5 text-app-compact text-app-accent">{m.race_plan_in_use()}</span>}
      <Button variant="app-outline" size="app-sm" className="max-sm:min-h-11" disabled={loadDisabled} onClick={onToggleLoaded}>{loaded ? m.race_plan_stop_using() : m.race_plan_use_in_race()}</Button>
      <Button variant="app-outline" size="app-sm" className="max-sm:min-h-11" disabled={pending} onClick={onOpen}>{m.race_plan_edit()}</Button>
      <DropdownMenu
        trigger={<Button variant="app-ghost" size="app-sm" className="max-sm:min-h-11 max-sm:min-w-11" aria-label={m.race_plan_more_actions({ name: plan.name })}><svg aria-hidden="true" className="size-4" viewBox="0 0 16 16" fill="currentColor"><circle cx="3" cy="8" r="1.4" /><circle cx="8" cy="8" r="1.4" /><circle cx="13" cy="8" r="1.4" /></svg></Button>}
        items={[
          { key: "duplicate", label: m.race_plan_duplicate(), disabled: pending, onClick: onDuplicate },
          { key: "duplicate-latest", label: m.race_plan_duplicate_latest(), disabled: pending, onClick: onRecalculate },
          { key: "delete", label: m.race_plan_delete(), disabled: deleteDisabled, className: "text-status-danger", onClick: onDelete },
        ]}
      />
    </div>
  </li>;
}

function isPlanLoaded(active: ReturnType<typeof useActiveRacePlans>["data"], plan: RacePlanSummary) {
  return active?.plans.some((item) => item.gameId === plan.gameId && item.carId === plan.carId && item.trackId === plan.trackId && item.id === plan.id) ?? false;
}

function filterPlans(saved: RacePlanSummary[], filter: string, carLabel: (id: string) => string, trackLabel: (id: string) => string) {
  const query = filter.trim().toLowerCase();
  if (!query) return saved;
  return saved.filter((plan) => [plan.name, carLabel(plan.carId), trackLabel(plan.trackId)].some((text) => text.toLowerCase().includes(query)));
}

function useSavedPlanActions() {
  const { m } = useRaceStrategyHost();
  const activate = useSetActiveRacePlan();
  const remove = useDeleteRacePlan();
  const fetchPlan = useFetchRacePlan();
  const [error, setError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<RacePlanSummary | null>(null);
  const inFlight = useRef(false);
  const toggleLoaded = (plan: RacePlanSummary, loaded: boolean) => {
    setError(null);
    activate.mutate({ gameId: plan.gameId, carId: plan.carId, trackId: plan.trackId, planId: loaded ? null : plan.id }, { onError: () => setError(m.race_plan_load_error()) });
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
  return { error, pendingId, deleting, setDeleting, toggleLoaded, withFullPlan, confirmDelete, activatePending: activate.isPending, deletePending: remove.isPending };
}

function SavedPlansStatus({ plans, active, error }: { plans: ReturnType<typeof useRacePlanSummaries>; active: ReturnType<typeof useActiveRacePlans>; error: string | null }) {
  const { m } = useRaceStrategyHost();
  const noPlans = !plans.isLoading && !plans.isError && plans.data?.plans.length === 0;
  return <>
    {plans.isLoading && <p role="status" className="text-app-detail">{m.common_loading()}</p>}
    <RetryAlert when={plans.isError} message={m.race_plan_load_error()} onRetry={() => void plans.refetch()} />
    <RetryAlert when={active.isError} message={m.race_plan_live_error()} onRetry={() => void active.refetch()} />
    {noPlans && <p className="rounded-xl border border-dashed border-app-border p-4 text-app-subtext text-app-text-muted">{m.race_plan_empty()}</p>}
    {error && <p role="alert" className="text-app-detail text-status-danger">{error}</p>}
  </>;
}

function SavedPlanList({ savedCount, visible, filter, onFilter, renderRow }: { savedCount: number; visible: RacePlanSummary[]; filter: string; onFilter(value: string): void; renderRow(plan: RacePlanSummary): ReactNode }) {
  const { m, Input } = useRaceStrategyHost();
  const hasSaved = savedCount > 0;
  return <>
    {hasSaved && <Input type="search" aria-label={m.race_plan_filter_label()} placeholder={m.race_plan_filter_label()} className="w-full max-w-sm border border-app-border-input bg-app-bg text-app-detail text-app-text" value={filter} onChange={(event) => onFilter(event.target.value)} />}
    {hasSaved && visible.length === 0 && <p role="status" className="rounded-xl border border-dashed border-app-border p-4 text-app-subtext text-app-text-muted">{m.race_plan_filter_empty()}</p>}
    {visible.length > 0 && <div data-testid="saved-strategies-table" className="overflow-hidden rounded-2xl border border-app-border bg-app-bg"><ul className="divide-y divide-app-border">
      {visible.map(renderRow)}
    </ul></div>}
  </>;
}

function SavedPlans({ gameId, onOpen, onRecalculate, onDuplicate }: { gameId: GameId; onOpen(plan: RacePlan): void; onRecalculate(plan: RacePlan): void; onDuplicate(plan: RacePlan): void }) {
  const { m } = useRaceStrategyHost();
  const plans = useRacePlanSummaries(gameId);
  const active = useActiveRacePlans();
  const actions = useSavedPlanActions();
  const { carLabel, trackLabel } = useCatalogLabels(gameId);
  const [filter, setFilter] = useState("");
  const saved = plans.data?.plans ?? [];
  const visible = filterPlans(saved, filter, carLabel, trackLabel);
  const loadDisabled = actions.activatePending || active.isError || active.isLoading;
  const { deleting, withFullPlan } = actions;
  return <section aria-label={m.race_plan_saved()} className="space-y-3">
    <SavedPlansStatus plans={plans} active={active} error={actions.error} />
    <SavedPlanList savedCount={saved.length} visible={visible} filter={filter} onFilter={setFilter} renderRow={(plan) => {
      const loaded = isPlanLoaded(active.data, plan);
      return <SavedPlanRow key={plan.id} plan={plan} derivedFrom={(plan as PlanSummaryWithOrigin).derivedFrom ?? null} carName={carLabel(plan.carId)} trackName={trackLabel(plan.trackId)} loaded={loaded} loadDisabled={loadDisabled} deleteDisabled={actions.deletePending} pending={actions.pendingId === plan.id}
        onOpen={() => void withFullPlan(plan.id, onOpen)} onRecalculate={() => void withFullPlan(plan.id, onRecalculate)} onDuplicate={() => void withFullPlan(plan.id, onDuplicate)} onToggleLoaded={() => actions.toggleLoaded(plan, loaded)} onDelete={() => actions.setDeleting(plan)} />;
    }} />
    <ConfirmDialog destructive open={deleting != null} title={m.race_plan_delete_confirm_title()} description={m.race_plan_delete_confirm_description({ name: deleting?.name ?? "" })} confirmLabel={m.race_plan_delete()} cancelLabel={m.strategy_cancel()} onConfirm={actions.confirmDelete} onOpenChange={(open) => { if (!open) actions.setDeleting(null); }} />
  </section>;
}

function usePreviewPlan(gameId: GameId) {
  const { api } = useRaceStrategyHost();
  const summaries = useRacePlanSummaries(gameId);
  const first = summaries.data?.plans[0];
  return useQuery({
    queryKey: racePlanKeys.plan(first?.id ?? `preview:${gameId}`),
    enabled: first != null,
    queryFn: async ({ signal }) => RacePlanSchema.parse(await api.getPlan(first!.id, signal)),
  });
}

export function RaceStrategiesPage({ gameId, sessionId }: { gameId: GameId; sessionId?: number }) {
  const { m, Button } = useRaceStrategyHost();
  const [generating, setGenerating] = useState(sessionId != null);
  const [recalculating, setRecalculating] = useState<RacePlan | null>(null);
  const [editing, setEditing] = useState<Editor | null>(null);
  const [saving, setSaving] = useState(false);
  const previewPlan = usePreviewPlan(gameId);
  const openEditor = (editor: Editor) => { setEditing(editor); setGenerating(false); setRecalculating(null); };
  if (editing) {
    return <section className="min-w-0 space-y-4" data-testid="race-strategies-page">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-app-border pb-3"><h1 className="text-app-title font-semibold tracking-tight">{m.race_plan_strategies()}</h1></header>
      <PlanEditor editing={editing} gameId={gameId} sessionId={sessionId} saving={saving} onSavingChange={setSaving} onClose={() => setEditing(null)} />
    </section>;
  }
  return <section className="min-w-0 space-y-5" data-testid="race-strategies-page">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-app-border pb-4"><div className="flex items-baseline gap-3"><h1 className="text-app-title font-semibold tracking-tight">{m.race_plan_strategies()}</h1><span aria-hidden="true" className="h-px w-10 bg-app-accent" /></div><div className="flex flex-wrap gap-2">
      {(!generating || recalculating) && <Button variant="app-primary" onClick={() => { setGenerating(true); setRecalculating(null); }}>{m.race_plan_generate()}</Button>}
    </div></header>
    {recalculating && <StrategyRecalculator key={recalculating.id} plan={recalculating} onGenerate={(draft, sources) => openEditor({ draft, sources, baseline: aggregateRacePlanEvidence(sources, draft.weather ?? "any") ?? undefined, original: recalculating })} />}
    {generating && !recalculating && <StrategyGenerator gameId={gameId} sessionId={sessionId} examplePlan={previewPlan.data ?? null} onGenerate={(draft, baseline, options, optionIndex) => {
      const selected = options[optionIndex] ?? options[0];
      openEditor({ draft: selected ? { ...draft, stints: selected.stints } : draft, baseline, options, optionIndex });
    }} />}
    <SavedPlans gameId={gameId} onOpen={(plan) => openEditor({ plan })} onRecalculate={(plan) => { setRecalculating(plan); setGenerating(false); }}
      onDuplicate={(plan) => openEditor({ plan, cloneName: m.race_plan_copy_name({ name: plan.name }).slice(0, 120) })} />
  </section>;
}
