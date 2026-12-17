import { Button } from "./bindings";
import { useMessages, useSaveSettings, useSettings } from "../bindings";
import { useLiveEngineerTtsStatus } from "../tts";

/** Chooses the race-engineer voice source for dev playback; bound to the `raceEngineerVoice` setting. */
export function DevLiveTtsSwitch() {
  const m = useMessages();
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const liveTts = displaySettings.raceEngineerVoice === "live-tts";
  const status = useLiveEngineerTtsStatus(liveTts).data;
  const choose = (raceEngineerVoice: "clips" | "live-tts") => { if (raceEngineerVoice !== displaySettings.raceEngineerVoice) saveSettings.mutate({ raceEngineerVoice }); };
  return <div className="flex flex-wrap items-center gap-3" role="group" aria-label={m.live_engineer_voice_source()}>
    <Button variant={liveTts ? "app-outline" : "selected-toggle"} size="app-sm" aria-pressed={!liveTts} onClick={() => choose("clips")}>{m.live_engineer_voice_source_clips()}</Button>
    <Button variant={liveTts ? "selected-toggle" : "app-outline"} size="app-sm" aria-pressed={liveTts} onClick={() => choose("live-tts")}>{m.live_engineer_voice_source_live_tts()}</Button>
    {liveTts && status?.state === "ready" && <span role="status" className="text-xs text-app-text-muted">{m.live_engineer_tts_status_ready()}</span>}
    {liveTts && status?.state === "unavailable" && <span role="alert" className="text-xs text-status-danger">{m.live_engineer_tts_status_unavailable({ reason: status.detail ?? status.reason })}</span>}
    {liveTts && (!status || status.state === "starting" || status.state === "disabled") && <span role="status" className="text-xs text-app-text-muted">{m.live_engineer_tts_status_starting()}</span>}
  </div>;
}
