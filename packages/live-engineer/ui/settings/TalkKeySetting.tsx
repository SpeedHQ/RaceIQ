import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { hotkeyFromEvent } from "@raceiq/runtime-config/overlay-hotkey-event";
import { type KeyboardEvent, useState } from "react";
import type { ZeroArgMessageKey } from "../message-key";
import { useOverlayTalkKeyStatus } from "../overlay-host";
import { isReservedTalkKey } from "../radio/talk-key";

const MODIFIER_KEYS = new Set(["Control", "Alt", "Shift", "Meta"]);
const CHIP = "rounded-lg bg-app-card-raised px-3 py-1.5 text-app-detail text-app-text";

type TalkKeyAttempt = { key: string } | { problem: ZeroArgMessageKey } | null;

/** Null while only a modifier is down. */
export function readTalkKey(event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">, hideHotkey: string | undefined): TalkKeyAttempt {
  if (MODIFIER_KEYS.has(event.key)) return null;
  const key = hotkeyFromEvent(event);
  if (!key) return { problem: "race_engineer_talk_key_bad_key" };
  return isReservedTalkKey(key, hideHotkey) ? { problem: "race_engineer_talk_key_reserved" } : { key };
}

export function TalkKeySetting() {
  const { displaySettings: { raceEngineerTalkKey: key } } = useSettings();
  const host = useOverlayTalkKeyStatus();
  const saveSettings = useSaveSettings();
  const [recording, setRecording] = useState(false);
  const [problem, setProblem] = useState<ZeroArgMessageKey | null>(null);

  const stopRecording = () => {
    setRecording(false);
    setProblem(null);
  };
  const save = (raceEngineerTalkKey: string) => {
    stopRecording();
    saveSettings.mutate({ raceEngineerTalkKey }, { onError: () => setProblem("race_engineer_settings_save_failed") });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Tab") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") return stopRecording();
    const attempt = readTalkKey(event, host?.hideHotkey);
    if (!attempt) return;
    if ("problem" in attempt) setProblem(attempt.problem);
    else save(attempt.key);
  };

  return <div className="space-y-2">
    <SettingRow id="talk-key" label={m.race_engineer_talk_key()} help={m.race_engineer_talk_key_hint()}>
      {recording
        ? <kbd role="textbox" tabIndex={0} ref={(node) => node?.focus()} aria-label={m.race_engineer_talk_key_recording_label()} className={`${CHIP} outline-2 outline-offset-2 outline-app-accent`} onKeyDown={onKeyDown} onBlur={stopRecording}>{m.race_engineer_talk_key_recording()}</kbd>
        : <kbd className={CHIP}>{key || m.race_engineer_talk_key_none()}</kbd>}
      {recording
        ? <Button type="button" variant="outline" className="!rounded-full" onMouseDown={(event) => event.preventDefault()} onClick={stopRecording}>{m.common_cancel()}</Button>
        : <>
          <Button type="button" variant="outline" className="!rounded-full" onClick={() => { setProblem(null); setRecording(true); }}>{key ? m.race_engineer_talk_key_change() : m.race_engineer_talk_key_set()}</Button>
          {key && <Button type="button" variant="outline" className="!rounded-full" onClick={() => save("")}>{m.race_engineer_talk_key_clear()}</Button>}
        </>}
    </SettingRow>
    {problem && <p role="alert" className="text-app-detail text-status-danger">{m[problem]()}</p>}
    {key && !problem && <TalkKeyStatus savedKey={key} hideHotkey={host?.hideHotkey} registered={host?.talkKeyRegistered ?? null} />}
  </div>;
}

export function TalkKeyStatus({ savedKey, hideHotkey, registered }: { savedKey: string; hideHotkey: string | undefined; registered: boolean | null }) {
  if (isReservedTalkKey(savedKey, hideHotkey)) return <p role="alert" className="text-app-detail text-status-danger">{m.race_engineer_talk_key_reserved()}</p>;
  if (registered === false) return <p role="alert" className="text-app-detail text-status-danger">{m.race_engineer_talk_key_in_use()}</p>;
  return <p className="text-app-detail text-app-text-secondary">{registered ? m.race_engineer_talk_key_registered() : m.race_engineer_talk_key_focus_only()}</p>;
}
