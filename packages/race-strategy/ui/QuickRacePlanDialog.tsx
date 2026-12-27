import { useId, useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { RacePlanBaseline, RacePlanInput, RacePlanWeather } from "@raceiq/shared/racing/strategy/race-plan";
import type { RankedPlan } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { compoundLabel } from "@raceiq/client-platform/format/compound-label";
import { m } from "@raceiq/client-platform/messages";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@raceiq/client-ui/dialog";
import { NativeSelect } from "@raceiq/client-ui/native-select";
import { useLiveSessionId } from "./live-session";
import { useCatalogLabels } from "./catalog-labels";
import { plannerMessages } from "./planner-messages";
import { RacePlanOptions } from "./RacePlanOptions";
import { GenerationReadinessPanel } from "./GenerationReadinessPanel";
import { usePaceEvidence, useSaveRacePlan, useSetActiveRacePlan } from "./race-plans";
import { useStrategyFormat } from "./strategy-format";
import { declaredCompoundOptions } from "@raceiq/race-strategy-core/contracts/race-rules";
import { QUICK_PLAN_DEFAULTS } from "@raceiq/shared/racing/strategy/auto-race-plan";
import {
  ConfirmDialog, PlanEditor, RaceLengthField, ResourceFields, generatorErrors, generatorTotalLaps, useGenerationEvidence,
  useGeneratorForm, useGeneratorSubmission, useLiveCapacity, useResourceValues, type Editor, type GeneratorForm,
} from "./RaceStrategiesPage";

const fieldClass = "mt-1 w-full border border-app-border-input bg-app-bg text-app-detail text-app-text";

type Generated = { input: RacePlanInput; baseline: RacePlanBaseline; options: RankedPlan[]; optionIndex: number };
type Step = { kind: "form" } | { kind: "options"; generated: Generated } | { kind: "edit"; editing: Editor; generated: Generated };

type Combo = { gameId: GameId; carId: string; trackId: string };

function useLiveTotalLaps({ gameId, carId, trackId }: Combo): number | null {
  const total = useTelemetryStore((state) => {
    const view = state.telemetryView;
    return view && view.simulator === gameId && view.identity.carId === carId && view.identity.trackId === trackId ? view.timing.totalLaps : null;
  });
  return total != null && Number.isInteger(total) && total > 0 ? total : null;
}

type Compounds = RacePlanInput["stints"][number]["compounds"];

function declareCompound(compounds: Compounds, compound: string): Compounds {
  return compounds.map((value) => value ?? compound) as Compounds;
}

function MeasuredRates({ source, gameId }: { source: RacePlanBaseline; gameId: GameId }) {
  const { strategyRateText } = useStrategyFormat();
  const fuel = gameId === "lmu" && source.virtualEnergy ? source.virtualEnergy : source.fuel;
  return <dl data-testid="quick-race-plan-rates" aria-label={m.race_plan_quick_measured()} className="grid min-w-0 gap-x-4 gap-y-1 rounded-lg border border-app-border px-3 py-2 text-app-detail sm:grid-cols-[auto_minmax(0,1fr)]">
    <dt className="text-app-text-muted">{m.race_plan_quick_fuel_rate()}</dt>
    <dd className="font-medium tabular-nums text-app-text">{strategyRateText(fuel)}</dd>
    <dt className="text-app-text-muted">{m.race_plan_quick_tire_rate()}</dt>
    <dd className="flex flex-wrap gap-x-3 tabular-nums text-app-text">{source.tires.map((rate, index) => <span key={index}><span className="text-app-text-muted">{["FL", "FR", "RL", "RR"][index]}</span> {strategyRateText(rate)}</span>)}</dd>
  </dl>;
}

function QuickPlanForm({ combo, sessionId, onGenerated }: { combo: Combo; sessionId: number | null; onGenerated(generated: Generated): void }) {
  const pm = plannerMessages(m);
  const { gameId, carId, trackId } = combo;
  const { carLabel, trackLabel } = useCatalogLabels(gameId);
  const [weather, setWeather] = useState<RacePlanWeather>("any");
  const [minPitStopsText, setMinPitStopsText] = useState(gameId === "f1-2025" ? "1" : "");
  const evidence = useGenerationEvidence(gameId, carId, trackId, weather, sessionId);
  const source = evidence.data?.baseline ?? null;
  const readiness = evidence.data?.readiness ?? null;
  const fractional = source?.fuelUnit === "tankFraction";
  const liveCapacity = useLiveCapacity(gameId, carId, trackId, fractional);
  const liveLaps = useLiveTotalLaps(combo);
  const form = useGeneratorForm();
  const resources = useResourceValues({ capacity: fractional ? "100" : liveCapacity ?? "", reserve: String(QUICK_PLAN_DEFAULTS.fuelReserve), energyReserve: String(QUICK_PLAN_DEFAULTS.energyReservePercent), margin: String(QUICK_PLAN_DEFAULTS.safetyMarginPercent) });
  const compoundOptions = declaredCompoundOptions(gameId);
  const [compound, setCompound] = useState("");
  const [compoundTouched, setCompoundTouched] = useState(false);
  const compoundMissing = compoundOptions.length > 0 && compound === "";
  const compoundId = useId();
  const laps = form.laps === 20 && liveLaps != null ? liveLaps : form.laps;
  const lengthForm = { ...form, laps };
  const totalLaps = generatorTotalLaps(lengthForm, source);
  const energy = gameId === "lmu";
  const name = `${trackLabel(trackId)} · ${new Date().toLocaleDateString()}`;
  const generatorForm: GeneratorForm = { name, mode: form.mode, minutes: form.minutes, totalLaps, weather, values: resources.values };
  const errors = generatorErrors(m, source, generatorForm, energy);
  const minText = minPitStopsText.trim();
  const minPitStops = /^\d+$/.test(minText) ? Number(minText) : undefined;
  const pitLimitError = minText !== "" && minPitStops === undefined ? pm.race_plan_error_pit_stops_invalid() : undefined;
  const inputsKey = JSON.stringify([weather, form.mode, form.minutes, totalLaps, resources.values, minText, compound]);
  const { generate, shown, fitError, optimizing, optimizeError } = useGeneratorSubmission({
    gameId, sessionId: sessionId ?? undefined, source, fractional, generatorForm, form, errors, inputsKey, minPitStops, pitLimitError,
    onGenerate: (input, baseline, options, optionIndex) => onGenerated(compound === "" ? { input, baseline, options, optionIndex } : {
      input: { ...input, stints: input.stints.map((stint) => ({ ...stint, compounds: declareCompound(stint.compounds, compound) })) },
      baseline,
      options: options.map((option) => ({ ...option, stints: option.stints.map((stint) => ({ ...stint, compounds: declareCompound(stint.compounds, compound) })) })),
      optionIndex,
    }),
  });
  const submit = () => {
    setCompoundTouched(true);
    if (compoundMissing) return;
    generate();
  };
  const resourceError = !!(shown.capacity || shown.reserve || shown.energyReserve || shown.margin);
  const advancedOpen = resourceError || (source != null && !fractional && liveCapacity == null);
  const advancedId = useId();
  const loading = evidence.isPending && evidence.fetchStatus !== "idle";
  return <form noValidate data-testid="quick-race-plan-form" className="space-y-4" onSubmit={(event) => { event.preventDefault(); submit(); }}>
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-app-surface/50 px-3 py-2 text-app-detail">
      <span className="font-semibold text-app-text">{trackLabel(trackId)}</span>
      <span aria-hidden="true" className="text-app-text-muted">·</span>
      <span className="text-app-text-secondary">{carLabel(carId)}</span>
      {sessionId != null && <span className="ml-auto rounded-full bg-app-accent/15 px-2 py-0.5 text-app-compact font-medium text-app-accent">{m.race_plan_quick_live_source()}</span>}
    </div>
    <div className="grid min-w-0 gap-3 sm:grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)] sm:items-end">
      <div role="radiogroup" aria-label={m.race_plan_length_mode()} className="inline-flex h-9 self-end rounded-md border border-app-border p-0.5">
        {(["laps", "time"] as const).map((mode) => <button key={mode} type="button" role="radio" aria-checked={form.mode === mode} onClick={() => form.setMode(mode)}
          className={`rounded px-3 text-app-detail ${form.mode === mode ? "bg-app-accent text-app-on-filled" : "text-app-text-muted hover:text-app-text"}`}>{mode === "laps" ? m.label_laps() : m.race_plan_time()}</button>)}
      </div>
      <RaceLengthField mode={form.mode} laps={laps} minutes={form.minutes} onLaps={form.setLaps} onMinutes={form.setMinutes} error={shown.length} />
      <label className="min-w-0 text-app-detail">{m.race_plan_weather()}<NativeSelect aria-label={m.race_plan_weather()} className={fieldClass} value={weather} onChange={(event) => setWeather(event.target.value as RacePlanWeather)}>
        <option value="any">{m.race_plan_weather_any()}</option><option value="dry">{m.race_plan_weather_dry()}</option><option value="wet">{m.race_plan_weather_wet()}</option>
      </NativeSelect></label>
    </div>
    {loading && <p role="status" className="text-app-detail text-app-text-muted">{m.common_loading()}</p>}
    {evidence.isError && <div role="alert" className="flex flex-wrap items-center gap-2 text-app-detail text-status-danger">{m.strategy_stints_error()}<Button type="button" size="sm" variant="app-outline" onClick={() => void evidence.refetch()}>{m.race_plan_quick_refresh()}</Button></div>}
    {readiness && <GenerationReadinessPanel gameId={gameId} readiness={readiness} ready={!!source} />}
    {source && <MeasuredRates source={source} gameId={gameId} />}
    {source && compoundOptions.length > 0 && <div className="min-w-0 text-app-detail">
      <label htmlFor={compoundId} className="font-medium text-app-text">{m.race_plan_quick_compound()}</label>
      <p id={`${compoundId}-hint`} className="text-app-compact text-app-text-muted">{m.race_plan_quick_compound_hint()}</p>
      <NativeSelect id={compoundId} data-testid="quick-race-plan-compound" className={`${fieldClass} sm:max-w-[50%]`} value={compound}
        aria-describedby={`${compoundId}-hint${compoundTouched && compoundMissing ? ` ${compoundId}-error` : ""}`} aria-invalid={compoundTouched && compoundMissing ? true : undefined}
        onChange={(event) => setCompound(event.target.value)}>
        <option value="">{m.race_plan_quick_compound_choose()}</option>
        {compoundOptions.map((value) => <option key={value} value={value}>{compoundLabel(value, m)}</option>)}
      </NativeSelect>
      {compoundTouched && compoundMissing && <p id={`${compoundId}-error`} role="alert" className="mt-1 text-status-danger">{m.race_plan_quick_compound_required()}</p>}
    </div>}
    {source && <details key={String(advancedOpen)} open={advancedOpen} className="rounded-lg border border-app-border">
      <summary id={advancedId} className="cursor-pointer px-3 py-2 text-app-detail font-medium text-app-text">{m.race_plan_quick_advanced()}</summary>
      <div aria-labelledby={advancedId} className="grid min-w-0 gap-3 border-t border-app-border p-3 sm:grid-cols-2">
        <ResourceFields fractional={fractional} energy={energy} values={resources.values} errors={shown} onChange={resources.change} />
        {fractional && <p className="text-app-compact text-app-text-muted sm:col-span-2">{m.race_plan_quick_capacity_hint()}</p>}
        <label className="min-w-0 text-app-detail">{pm.race_plan_min_pit_stops()}<AppInput className={fieldClass} type="number" min={0} step={1} value={minPitStopsText} aria-invalid={pitLimitError ? true : undefined} onChange={(event) => setMinPitStopsText(event.target.value)} /></label>
      </div>
    </details>}
    {pitLimitError && <p role="alert" className="text-app-detail text-status-danger">{pitLimitError}</p>}
    {fitError && <p role="alert" className="text-app-detail text-status-danger">{fitError}</p>}
    {optimizeError && <p role="alert" data-testid="optimize-error" className="text-app-detail text-status-danger">{optimizeError}</p>}
    <div className="flex flex-wrap items-center justify-end gap-2">
      {readiness && !source && <Button type="button" variant="app-outline" className="mr-auto max-sm:min-h-11" disabled={evidence.isFetching} onClick={() => void evidence.refetch()}>{evidence.isFetching ? m.common_loading() : m.race_plan_quick_refresh()}</Button>}
      <Button variant="app-primary" type="submit" data-testid="quick-race-plan-generate" className="max-sm:min-h-11 max-sm:w-full" disabled={!source || optimizing || !!pitLimitError}>{optimizing ? m.common_loading() : m.race_plan_quick_generate()}</Button>
    </div>
  </form>;
}

function QuickPlanOptions({ combo, generated, onSelect, onBack, onEdit, onSaved }: {
  combo: Combo; generated: Generated; onSelect(index: number): void; onBack(): void; onEdit(): void; onSaved(): void;
}) {
  const save = useSaveRacePlan();
  const activate = useSetActiveRacePlan();
  const pace = usePaceEvidence(combo.gameId, combo.carId, combo.trackId, generated.baseline.pi);
  const [error, setError] = useState<string | null>(null);
  const option = generated.options[generated.optionIndex] ?? generated.options[0];
  const pending = save.isPending || activate.isPending;
  const saveAndUse = async () => {
    if (!option || pending) return;
    setError(null);
    try {
      const saved = await save.mutateAsync({ input: { ...generated.input, stints: option.stints } });
      await activate.mutateAsync({ gameId: combo.gameId, carId: combo.carId, trackId: combo.trackId, planId: saved.id });
      onSaved();
    } catch {
      setError(m.race_plan_save_error());
    }
  };
  return <div data-testid="quick-race-plan-options" className="space-y-4">
    <RacePlanOptions options={generated.options} selectedIndex={generated.optionIndex} onSelect={onSelect} gameId={combo.gameId}
      timed={generated.input.raceLength?.mode === "time"} pitTimeSource={pace.data?.pitTime.source ?? "settings"} backfillPending={pace.data?.backfill.pending} />
    {error && <p role="alert" className="text-app-detail text-status-danger">{error}</p>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Button type="button" variant="app-ghost" disabled={pending} onClick={onBack}>{m.common_back()}</Button>
      <div className="flex flex-wrap gap-2 max-sm:w-full">
        <Button type="button" variant="app-outline" disabled={pending} onClick={onEdit} className="max-sm:flex-1">{m.race_plan_edit()}</Button>
        <Button type="button" variant="app-primary" data-testid="quick-race-plan-save" disabled={pending || !option} onClick={() => void saveAndUse()} className="max-sm:flex-1">{pending ? m.common_loading() : m.race_plan_quick_save_use()}</Button>
      </div>
    </div>
  </div>;
}

export function QuickRacePlanDialog({ gameId, sessionId, carId, trackId, triggerLabel, triggerVariant = "app-primary" }: {
  gameId: GameId; sessionId?: number; carId: string | null; trackId: string | null; triggerLabel?: string; triggerVariant?: "app-primary" | "app-outline";
}) {
  const liveSessionId = useLiveSessionId(sessionId ?? null);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>({ kind: "form" });
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  if (!carId || !trackId) return null;
  const combo: Combo = { gameId, carId, trackId };
  const reset = () => { setStep({ kind: "form" }); setDirty(false); setSaving(false); };
  const close = () => { setOpen(false); setConfirmingDiscard(false); reset(); };
  const changeOpen = (next: boolean) => {
    if (next) { setNotice(null); setOpen(true); return; }
    if (saving) return;
    if (step.kind === "edit" && dirty) { setConfirmingDiscard(true); return; }
    close();
  };
  const selectOption = (generated: Generated, index: number) => setStep({ kind: "options", generated: { ...generated, optionIndex: index } });
  return <>
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger render={<Button variant={triggerVariant} size="sm" data-testid="generate-race-plan-trigger" className="shrink-0">{triggerLabel ?? m.race_plan_generate()}</Button>} />
      <DialogContent size={step.kind === "edit" ? "wide" : "lg"} data-testid="generate-race-plan-dialog" className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{m.race_plan_quick_title()}</DialogTitle>
          {step.kind === "form" && <DialogDescription>{m.race_plan_quick_description()}</DialogDescription>}
        </DialogHeader>
        {step.kind === "form" && <QuickPlanForm combo={combo} sessionId={liveSessionId} onGenerated={(generated) => setStep({ kind: "options", generated })} />}
        {step.kind === "options" && <QuickPlanOptions combo={combo} generated={step.generated} onSelect={(index) => selectOption(step.generated, index)} onBack={() => setStep({ kind: "form" })}
          onEdit={() => { const { input, baseline, options, optionIndex } = step.generated; const chosen = options[optionIndex]; setStep({ kind: "edit", generated: step.generated, editing: { draft: chosen ? { ...input, stints: chosen.stints } : input, baseline, options, optionIndex } }); }}
          onSaved={() => { close(); setNotice(m.race_plan_quick_saved()); }} />}
        {step.kind === "edit" && <PlanEditor editing={step.editing} gameId={gameId} sessionId={liveSessionId ?? undefined} saving={saving} backLabel={m.common_back()} onSavingChange={setSaving} onDirtyChange={setDirty} onClose={() => { setDirty(false); setStep({ kind: "options", generated: step.generated }); }} />}
      </DialogContent>
    </Dialog>
    {notice && <p role="status" data-testid="quick-race-plan-saved" className="sr-only">{notice}</p>}
    <ConfirmDialog open={confirmingDiscard} title={m.race_plan_discard_title()} description={m.race_plan_discard_description()} confirmLabel={m.race_plan_discard_confirm()} cancelLabel={m.race_plan_keep_editing()} onConfirm={close} onOpenChange={setConfirmingDiscard} />
  </>;
}
