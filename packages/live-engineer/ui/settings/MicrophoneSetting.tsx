import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { chooseMicrophone, chosenMicrophone, listMicrophones, type Microphone } from "@raceiq/voice-input";
import { useEffect, useState } from "react";
import { VoiceActivity } from "../radio/EngineerVoiceControls";
import { type EngineerVoice, useMicrophoneTest, useSharedEngineerVoice } from "../radio/useEngineerVoice";

/** Device names are hidden until the microphone has been opened once, so the list is read again when `isOpen` changes. */
function useMicrophones(isOpen: boolean): Microphone[] {
  const [microphones, setMicrophones] = useState<Microphone[]>([]);
  useEffect(() => {
    let isCurrent = true;
    const refresh = () => void listMicrophones().then((found) => { if (isCurrent) setMicrophones(found); }, () => {});
    refresh();
    navigator.mediaDevices?.addEventListener?.("devicechange", refresh);
    return () => {
      isCurrent = false;
      navigator.mediaDevices?.removeEventListener?.("devicechange", refresh);
    };
  }, [isOpen]);
  return microphones;
}

function reopen({ mic, snapshot }: EngineerVoice) {
  if (snapshot.phase === "off") return;
  mic.stop();
  mic.start();
}

export function MicrophoneSetting() {
  const voice = useSharedEngineerVoice();
  const test = useMicrophoneTest();
  const isTesting = test.snapshot.phase !== "off";
  const isVoiceOn = voice.snapshot.phase !== "off";
  const microphones = useMicrophones(voice.snapshot.phase === "on" || test.snapshot.phase === "on");
  const [chosen, setChosen] = useState(chosenMicrophone);
  const selected = microphones.some(({ id }) => id === chosen) ? chosen : "";

  const choose = (id: string) => {
    chooseMicrophone(id);
    setChosen(id);
    reopen(voice);
    reopen(test);
  };

  return <div className="space-y-3">
    <SettingRow id="microphone" label={m.race_engineer_mic()} help={m.race_engineer_mic_hint()}>
      <SearchSelect value={selected} onChange={choose} options={[{ value: "", label: m.race_engineer_mic_default() }, ...microphones.map(({ id, label }) => ({ value: id, label }))]} ariaLabel={m.race_engineer_mic()} className="w-64" />
      {!isVoiceOn && <Button type="button" variant="outline" className="!rounded-full" onClick={isTesting || test.setup.open ? test.stop : test.start}>
        {isTesting || test.setup.open ? m.race_engineer_mic_test_stop() : m.race_engineer_mic_test()}
      </Button>}
    </SettingRow>
    {!isVoiceOn && <VoiceActivity voice={test} />}
  </div>;
}
