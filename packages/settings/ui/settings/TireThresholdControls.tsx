import { useEffect, useMemo, useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import { getAllGames } from "@raceiq/shared/games/registry";
import { getTireCompoundOptions, getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { compoundLabel } from "@raceiq/client-platform/format/compound-label";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { NativeSelect } from "@raceiq/client-ui/native-select";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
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
  return <>
    <SettingRow id="tire-compound" htmlFor={`tire-compound-${gameId}`} label={m.threshold_compound_label()}>
      <NativeSelect id={`tire-compound-${gameId}`} value={compound} disabled={locked} onChange={(event) => onCompound(event.target.value)} className="w-65 max-w-full">
        {compoundOptions.map((option) => <option key={option} value={option}>{option === "default" ? m.threshold_default_compound() : compoundLabel(option, m)}</option>)}
      </NativeSelect>
    </SettingRow>
    <SettingRow id="tire-custom-compound" htmlFor={`tire-custom-compound-${gameId}`} label={m.threshold_custom_compound_label()}>
      <Input id={`tire-custom-compound-${gameId}`} placeholder={m.threshold_custom_compound_placeholder()} value={customCompound} disabled={locked} onChange={(event) => setCustomCompound(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addCustomCompound(); } }} className="w-65 max-w-full" />
      <Button type="button" variant="outline" className="!rounded-full" disabled={locked || !customCompound.trim()} onClick={addCustomCompound}>{m.threshold_add_compound()}</Button>
    </SettingRow>
  </>;
}

function ThresholdInputs({ gameId, draft, locked, onChange }: { gameId: GameId; draft: Draft | null; locked: boolean; onChange(patch: Partial<Draft>): void }) {
  return <>
    <SettingRow id="tire-cliff" htmlFor={`tire-cliff-${gameId}`} label={m.threshold_cliff_label()}>
      <Input id={`tire-cliff-${gameId}`} type="number" min="0" max="100" value={draft?.cliffPct ?? ""} disabled={locked} onChange={(event) => onChange({ cliffPct: event.target.value })} className="w-24 tabular-nums" />
    </SettingRow>
    <SettingRow id="tire-dead" htmlFor={`tire-dead-${gameId}`} label={m.threshold_dead_label()}>
      <Input id={`tire-dead-${gameId}`} type="number" min="0" max="100" value={draft?.deadPct ?? ""} disabled={locked} onChange={(event) => onChange({ deadPct: event.target.value })} className="w-24 tabular-nums" />
    </SettingRow>
  </>;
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
    {invalid && <p role="alert" className="text-app-detail text-status-danger">{m.threshold_validation_error()}</p>}
    {error && <p role="alert" className="text-app-detail text-status-danger">{m.threshold_save_failed()}</p>}
    {saved && <p role="status" className="text-app-detail text-app-text-secondary">{m.threshold_saved()}</p>}
  </>;
}

function GamePicker({ gameId, locked, onGame }: { gameId: GameId; locked: boolean; onGame(gameId: GameId): void }) {
  return <SettingRow id="tire-game" htmlFor="tire-threshold-game" label={m.threshold_game_label()}>
    <NativeSelect id="tire-threshold-game" value={gameId} disabled={locked} onChange={(event) => onGame(event.target.value as GameId)} className="w-65 max-w-full">
      {getAllGames().map((game) => <option key={game.id} value={game.id}>{game.displayName}</option>)}
    </NativeSelect>
  </SettingRow>;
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
    <SettingGroup title={m.threshold_games_title()} description={m.threshold_settings_title()}>
      <GamePicker gameId={gameId} locked={locked} onGame={(next) => { setGameId(next); setCompound("default"); }} />
      <CompoundPicker gameId={gameId} compound={compound} compoundOptions={compoundOptions} locked={locked} onCompound={setCompound} />
      <p className="text-app-detail text-app-text-secondary">{m.threshold_effective_values({ cliff: effective.cliffPct, dead: effective.deadPct })}</p>
      <ThresholdInputs gameId={gameId} draft={draft} locked={locked} onChange={editDraft} />
      <ThresholdMessages invalid={invalid} error={status.error} saved={status.saved} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" className="!rounded-full" disabled={locked || invalid || !changed} onClick={() => void save()}>{status.pending ? m.common_saving() : m.common_save()}</Button>
        <Button type="button" variant="destructive-outline" className="!rounded-full" disabled={locked || !savedOverride} onClick={() => void status.persist(withoutOverride(overrides, gameId, compound), false)}>{m.threshold_reset()}</Button>
      </div>
    </SettingGroup>
  );
}
