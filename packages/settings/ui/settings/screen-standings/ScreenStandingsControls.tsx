import { useSaveSettings, type ScreenStandingsSettingsUpdate } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { Button } from "@raceiq/client-ui/button";
import { NativeSelect } from "@raceiq/client-ui/native-select";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { Switch } from "@raceiq/client-ui/switch";
import type { ScreenCar, ScreenPenalty, ScreenStandings, ScreenStandingsGame, ScreenStandingsGameSettings } from "@raceiq/shared/telemetry/live/screen-standings";
import { stateText } from "./state-text";
import { useBoardEdit } from "./useBoardEdit";
import { useScreenStandings } from "./useScreenStandings";
import { StandingsTable } from "./StandingsTable";

const STATUS_INTERVAL_MS = 1000;

function gapText({ gapS, side, didNotFinish }: ScreenCar): string | null {
  if (didNotFinish) return m.race_result_dnf();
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

type BoardEdit = ReturnType<typeof useBoardEdit>;

function editText(active: BoardEdit["active"], gameName: string): string | null {
  if (active === "waiting") return m.settings_standings_edit_waiting();
  return active === "open" ? m.settings_standings_edit_open({ game: gameName }) : null;
}

function ErrorText({ children }: { children: string }) {
  return <p role="alert" className="text-app-detail text-status-danger">{children}</p>;
}

function CarsTable({ latest, gameId }: { latest: ScreenStandings | null | undefined; gameId: ScreenStandingsGame }) {
  if (!latest || latest.gameId !== gameId || latest.cars.length === 0) return null;
  return (
    <StandingsTable
      label={m.settings_standings_cars()}
      rows={latest.cars.map((car) => ({ position: String(car.position), name: car.name, gap: gapText(car), penalty: penaltyText(car.penalty), ...(gameId === "fm-2023" ? { pitStops: car.pitStops } : { inPit: car.inPit }) }))}
    />
  );
}

function EditActions({ edit }: { edit: BoardEdit }) {
  return edit.active === "open"
    ? <Button variant="outline" className="!rounded-full" disabled={edit.isCancelling} onClick={edit.cancel}>{m.common_cancel()}</Button>
    : <Button className="!rounded-full" disabled={edit.active === "waiting"} onClick={edit.start}>{m.settings_standings_edit_window()}</Button>;
}

function SayDriversByRow({ gameId, settings, settingsLoaded, saveSettings }: {
  gameId: ScreenStandingsGame;
  settings: ScreenStandingsGameSettings;
  settingsLoaded: boolean;
  saveSettings: ReturnType<typeof useSaveSettings>;
}) {
  if (gameId !== "ac-evo" || !settings.enabled) return null;
  const id = `screen-standings-${gameId}-say-by`;
  return (
    <SettingRow id={id} label={m.settings_standings_say_by_label()} help={m.settings_standings_say_by_help()}>
      <NativeSelect
        id={id}
        value={settings.sayDriversBy ?? "name"}
        disabled={!settingsLoaded || saveSettings.isPending}
        onChange={(event) => saveSettings.mutate({ screenStandings: { "ac-evo": { sayDriversBy: event.target.value === "number" ? "number" : "name" } } })}
      >
        <option value="name">{m.settings_standings_say_by_name()}</option>
        <option value="number">{m.settings_standings_say_by_number()}</option>
      </NativeSelect>
    </SettingRow>
  );
}

export function ScreenStandingsControls({ gameId, gameName }: { gameId: ScreenStandingsGame; gameName: string }) {
  const { settings, settingsLoaded, state, status } = useScreenStandings(gameId, STATUS_INTERVAL_MS);
  const saveSettings = useSaveSettings();
  const edit = useBoardEdit(gameId);
  const canEdit = settings.enabled && state !== "unsupported";
  const text = (canEdit ? editText(edit.active, gameName) : null) ?? stateText(state, gameId);
  const editError = edit.hasRequestFailed ? m.settings_standings_edit_error() : stateText(edit.problem, gameId);
  const descriptionId = `screen-standings-${gameId}-desc`;

  function setEnabled(enabled: boolean) {
    const screenStandings: ScreenStandingsSettingsUpdate = { [gameId]: { enabled } };
    saveSettings.mutate({ screenStandings }, {
      onSuccess: () => { if (enabled && !settings.region) edit.start(); },
    });
  }

  return (
    <div className="mt-3 space-y-3 rounded-lg bg-app-card-raised p-4">
      <SettingRow id={`screen-standings-${gameId}`} label={m.settings_standings_label()} help={<span id={descriptionId}>{m.settings_standings_desc()}</span>}>
        <Switch
          aria-label={m.settings_standings_label()}
          aria-describedby={descriptionId}
          checked={settings.enabled}
          disabled={!settingsLoaded || saveSettings.isPending || edit.active !== null || (!settings.enabled && state === "unsupported")}
          onCheckedChange={setEnabled}
        />
      </SettingRow>
      <SayDriversByRow gameId={gameId} settings={settings} settingsLoaded={settingsLoaded} saveSettings={saveSettings} />
      <p role="status" className={text ? "text-app-detail text-app-text" : "sr-only"}>{text}</p>
      {settings.enabled && status.isError && <ErrorText>{m.settings_standings_status_error()}</ErrorText>}
      {saveSettings.isError && <ErrorText>{m.settings_standings_save_error()}</ErrorText>}
      {settings.enabled && editError && editError !== text && <ErrorText>{editError}</ErrorText>}
      {state === "reading" && <CarsTable latest={status.data?.latest} gameId={gameId} />}
      {canEdit && <EditActions edit={edit} />}
    </div>
  );
}
