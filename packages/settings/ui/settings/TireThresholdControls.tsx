import { useEffect, useMemo, useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import { getAllGames } from "@raceiq/shared/games/registry";
import { getTireCompoundOptions, getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { compoundLabel } from "@raceiq/client-platform/format/compound-label";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { Label } from "@raceiq/client-ui/label";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import type { TireThresholdOverrides, TireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";

type Draft = { cliffPct: string; deadPct: string };

function parsePct(value: string | undefined) {
  return value === "" ? Number.NaN : Number(value);
}

function thresholdsInvalid(cliff: number, dead: number) {
  if (!Number.isFinite(cliff) || !Number.isFinite(dead)) return true;
  return cliff < 0 || dead < 0 || cliff > 100 || dead > 100 || dead >= cliff;
}

function withoutOverride(overrides: TireThresholdOverrides, gameId: GameId, compound: string): TireThresholdOverrides {
  const gameOverrides = { ...overrides[gameId] };
  delete gameOverrides[compound];
  const nextOverrides = { ...overrides };
  if (Object.keys(gameOverrides).length) nextOverrides[gameId] = gameOverrides;
  else delete nextOverrides[gameId];
  return nextOverrides;
}

function CompoundPicker({ gameId, compound, compoundOptions, locked, onCompound }: { gameId: GameId; compound: string; compoundOptions: string[]; locked: boolean; onCompound(compound: string): void }) {
  const [customCompound, setCustomCompound] = useState("");
  function addCustomCompound() {
    const value = customCompound.trim().toLowerCase();
    if (!value) return;
    onCompound(value);
    setCustomCompound("");
  }
  return <div>
    <Label htmlFor={`tire-compound-${gameId}`} className="text-app-text-secondary">{m.threshold_compound_label()}</Label>
    <select id={`tire-compound-${gameId}`} aria-label={m.threshold_compound_label()} value={compound} disabled={locked} onChange={(event) => onCompound(event.target.value)} className="mt-1.5 h-9 w-full rounded-md border border-app-border-input bg-app-surface px-3 text-sm text-app-text">
      {compoundOptions.map((option) => <option key={option} value={option}>{option === "default" ? m.threshold_default_compound() : compoundLabel(option, m)}</option>)}
    </select>
    <div className="mt-2 flex gap-2">
      <Input aria-label={m.threshold_custom_compound_label()} placeholder={m.threshold_custom_compound_placeholder()} value={customCompound} disabled={locked} onChange={(event) => setCustomCompound(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addCustomCompound(); } }} />
      <Button type="button" variant="app-outline" size="app-sm" disabled={locked || !customCompound.trim()} onClick={addCustomCompound}>{m.threshold_add_compound()}</Button>
    </div>
  </div>;
}

function ThresholdInputs({ gameId, draft, locked, onChange }: { gameId: GameId; draft: Draft | null; locked: boolean; onChange(patch: Partial<Draft>): void }) {
  return <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
    <div>
      <Label htmlFor={`tire-cliff-${gameId}`} className="text-app-text-secondary">{m.threshold_cliff_label()}</Label>
      <Input id={`tire-cliff-${gameId}`} aria-label={m.threshold_cliff_label()} type="number" min="0" max="100" value={draft?.cliffPct ?? ""} disabled={locked} onChange={(event) => onChange({ cliffPct: event.target.value })} />
    </div>
    <div>
      <Label htmlFor={`tire-dead-${gameId}`} className="text-app-text-secondary">{m.threshold_dead_label()}</Label>
      <Input id={`tire-dead-${gameId}`} aria-label={m.threshold_dead_label()} type="number" min="0" max="100" value={draft?.deadPct ?? ""} disabled={locked} onChange={(event) => onChange({ deadPct: event.target.value })} />
    </div>
  </div>;
}

function draftValidity(draft: Draft | null, savedOverride: TireThresholds | undefined) {
  const cliff = parsePct(draft?.cliffPct);
  const dead = parsePct(draft?.deadPct);
  const changed = !savedOverride || cliff !== savedOverride.cliffPct || dead !== savedOverride.deadPct;
  return { next: { cliffPct: cliff, deadPct: dead }, invalid: thresholdsInvalid(cliff, dead), changed };
}

function useThresholdPersistence() {
  const saveSettings = useSaveSettings();
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  async function persist(nextOverrides: TireThresholdOverrides, markSaved: boolean) {
    setError(false);
    setSaved(false);
    try {
      await saveSettings.mutateAsync({ tireThresholdOverrides: nextOverrides });
      if (markSaved) setSaved(true);
    } catch {
      setError(true);
    }
  }
  const clearStatus = () => { setError(false); setSaved(false); };
  return { pending: saveSettings.isPending, error, saved, persist, setError, setSaved, clearStatus };
}

function ThresholdMessages({ invalid, error, saved }: { invalid: boolean; error: boolean; saved: boolean }) {
  return <>
    {invalid && <p role="alert" className="text-xs text-status-danger">{m.threshold_validation_error()}</p>}
    {error && <p role="alert" className="text-xs text-status-danger">{m.threshold_save_failed()}</p>}
    {saved && <p role="status" className="text-xs text-app-text-muted">{m.threshold_saved()}</p>}
  </>;
}

function GamePicker({ gameId, locked, onGame }: { gameId: GameId; locked: boolean; onGame(gameId: GameId): void }) {
  const games = getAllGames();
  return <div>
    <Label htmlFor="tire-threshold-game" className="text-app-text-secondary">{m.threshold_game_label()}</Label>
    <select id="tire-threshold-game" aria-label={m.threshold_game_label()} value={gameId} disabled={locked} onChange={(event) => onGame(event.target.value as GameId)} className="mt-1.5 h-9 w-full rounded-md border border-app-border-input bg-app-surface px-3 text-sm text-app-text">
      {games.map((game) => <option key={game.id} value={game.id}>{game.displayName}</option>)}
    </select>
  </div>;
}

export function TireThresholdControls() {
  const [gameId, setGameId] = useState<GameId>(getAllGames()[0]!.id);
  const { displaySettings, settingsLoaded } = useSettings();
  const status = useThresholdPersistence();
  const overrides = displaySettings.tireThresholdOverrides ?? {};
  const options = getTireCompoundOptions(gameId);
  const [compound, setCompound] = useState("default");
  const [draft, setDraft] = useState<Draft | null>(null);
  const compoundOptions = useMemo(() => [...new Set([...options, ...Object.keys(overrides[gameId] ?? {}), compound])], [options, overrides, gameId, compound]);
  const savedOverride = overrides[gameId]?.[compound];
  const effective = getTireThresholds(overrides, gameId, compound);
  const { setError, setSaved } = status;

  useEffect(() => {
    setDraft({ cliffPct: String(effective.cliffPct), deadPct: String(effective.deadPct) });
    setError(false);
  }, [gameId, compound, effective.cliffPct, effective.deadPct]);
  useEffect(() => { setSaved(false); }, [gameId, compound]);

  const locked = !settingsLoaded || status.pending;
  const { next, invalid, changed } = draftValidity(draft, savedOverride);

  async function save() {
    if (invalid || !draft) return;
    await status.persist({ ...overrides, [gameId]: { ...overrides[gameId], [compound]: next } }, true);
  }

  function editDraft(patch: Partial<Draft>) {
    setDraft((current) => ({ cliffPct: current?.cliffPct ?? "", deadPct: current?.deadPct ?? "", ...patch }));
    status.clearStatus();
  }

  return (
    <div className="mt-4 max-w-xl space-y-3 rounded border border-app-border-input bg-app-surface p-3">
      <h3 className="text-sm font-semibold text-app-text">{m.threshold_settings_title()}</h3>
      <GamePicker gameId={gameId} locked={locked} onGame={(next) => { setGameId(next); setCompound("default"); }} />
      <CompoundPicker gameId={gameId} compound={compound} compoundOptions={compoundOptions} locked={locked} onCompound={setCompound} />
      <p className="text-xs text-app-text-muted">{m.threshold_effective_values({ cliff: effective.cliffPct, dead: effective.deadPct })}</p>
      <ThresholdInputs gameId={gameId} draft={draft} locked={locked} onChange={editDraft} />
      <ThresholdMessages invalid={invalid} error={status.error} saved={status.saved} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="app-outline" size="app-sm" disabled={locked || !savedOverride} onClick={() => void status.persist(withoutOverride(overrides, gameId, compound), false)}>{m.threshold_reset()}</Button>
        <Button type="button" variant="app-primary" size="app-sm" disabled={locked || invalid || !changed} onClick={() => void save()}>{status.pending ? m.common_saving() : m.common_save()}</Button>
      </div>
    </div>
  );
}
