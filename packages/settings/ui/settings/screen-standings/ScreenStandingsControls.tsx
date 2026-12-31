import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { Button } from "@raceiq/client-ui/button";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { Switch } from "@raceiq/client-ui/switch";
import type { ScreenCar, ScreenPenalty, ScreenStandingsGame, ScreenStandingsGameSettings, ScreenStandingsState, ScreenStandingsStatus } from "@raceiq/shared/telemetry/live/screen-standings";
import { BoardAreaDialog } from "./BoardAreaDialog";
import { fetchScreenStandingsStatus } from "./requests";
import { StandingsTable } from "./StandingsTable";

const STATUS_INTERVAL_MS = 1000;

/** Saved settings win over a status that was read before the save. */
function shownState(gameId: ScreenStandingsGame, { enabled, region }: ScreenStandingsGameSettings, status: ScreenStandingsStatus | undefined): ScreenStandingsState | null {
  if (status?.state === "unsupported") return "unsupported";
  if (!enabled) return "off";
  if (!region) return "needs-region";
  if (!status) return null;
  if (status.gameId !== null && status.gameId !== gameId) return "waiting-for-race";
  return status.state === "off" || status.state === "needs-region" ? "waiting-for-race" : status.state;
}

function stateText(state: ScreenStandingsState | null, gameId: ScreenStandingsGame): string | null {
  switch (state) {
    case "needs-region": return m.settings_standings_state_needs_region();
    case "waiting-for-race": return m.settings_standings_state_waiting();
    case "reading": return m.settings_standings_state_reading();
    case "unreadable": return gameId === "fm-2023" ? m.settings_standings_state_unreadable_forza() : m.settings_standings_state_unreadable_evo();
    case "unsupported": return m.settings_standings_state_unsupported();
    case "capture-failed": return m.settings_standings_state_capture_failed();
    case "window-not-found": return m.settings_standings_state_window_not_found();
    case "off":
    case null: return null;
  }
}

function gapText({ gapS, side }: ScreenCar): string | null {
  if (gapS === null) return null;
  const gap = gapS.toLocaleString(getLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return side === "ahead" ? m.settings_standings_gap_ahead({ gap }) : m.settings_standings_gap_behind({ gap });
}

function penaltyText(penalty: ScreenPenalty | null): string | null {
  switch (penalty?.kind) {
    case "time": return m.settings_standings_penalty_time({ seconds: penalty.seconds.toLocaleString(getLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 2 }) });
    case "drive-through": return m.settings_standings_penalty_drive_through();
    case "distance": return `${penalty.value.toLocaleString(getLocale(), { maximumFractionDigits: 3 })} ${penalty.unit}`;
    case undefined: return null;
  }
}

export function ScreenStandingsControls({ gameId, gameName }: { gameId: ScreenStandingsGame; gameName: string }) {
  const { displaySettings, settingsLoaded } = useSettings();
  const saveSettings = useSaveSettings();
  const [choosingArea, setChoosingArea] = useState(false);
  const saved = displaySettings.screenStandings;
  const settings = saved[gameId];
  const status = useQuery({
    queryKey: ["screen-standings-status", gameId],
    queryFn: () => fetchScreenStandingsStatus(gameId),
    refetchInterval: settings.enabled ? STATUS_INTERVAL_MS : false,
  });
  const state = shownState(gameId, settings, status.isError ? undefined : status.data);
  const text = stateText(state, gameId);
  const descriptionId = `screen-standings-${gameId}-desc`;
  const latest = state === "reading" && status.data?.latest?.gameId === gameId ? status.data.latest : null;

  function save(change: Partial<ScreenStandingsGameSettings>, onSuccess?: () => void) {
    saveSettings.mutate({ screenStandings: { ...saved, [gameId]: { ...settings, ...change } } }, { onSuccess });
  }

  function setEnabled(enabled: boolean) {
    save({ enabled }, () => { if (enabled && !settings.region) setChoosingArea(true); });
  }

  return (
    <div className="mt-3 space-y-3 rounded-lg bg-app-card-raised p-4">
      <SettingRow id={`screen-standings-${gameId}`} label={m.settings_standings_label()} help={<span id={descriptionId}>{m.settings_standings_desc()}</span>}>
        <Switch
          aria-label={m.settings_standings_label()}
          aria-describedby={descriptionId}
          checked={settings.enabled}
          disabled={!settingsLoaded || saveSettings.isPending || (!settings.enabled && state === "unsupported")}
          onCheckedChange={setEnabled}
        />
      </SettingRow>
      <p role="status" className={text ? "text-app-detail text-app-text" : "sr-only"}>{text}</p>
      {settings.enabled && status.isError && <p role="alert" className="text-app-detail text-status-danger">{m.settings_standings_status_error()}</p>}
      {saveSettings.isError && !choosingArea && <p role="alert" className="text-app-detail text-status-danger">{m.settings_standings_save_error()}</p>}
      {latest && latest.cars.length > 0 && (
        <StandingsTable
          label={m.settings_standings_cars()}
          rows={latest.cars.map((car) => ({ position: String(car.position), name: car.name, gap: gapText(car), penalty: penaltyText(car.penalty) }))}
        />
      )}
      {settings.enabled && state !== "unsupported" && (
        <Button className="!rounded-full" onClick={() => { saveSettings.reset(); setChoosingArea(true); }}>{m.settings_standings_choose_area()}</Button>
      )}
      <BoardAreaDialog
        gameId={gameId}
        gameName={gameName}
        savedRegion={settings.region}
        open={choosingArea}
        saving={saveSettings.isPending}
        saveFailed={saveSettings.isError}
        onSave={(region) => save({ region }, () => setChoosingArea(false))}
        onClose={() => setChoosingArea(false)}
      />
    </div>
  );
}
