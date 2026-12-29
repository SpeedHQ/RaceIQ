import { m } from "@raceiq/client-platform/messages";
import { Input } from "@raceiq/client-ui/input";
import { Label } from "@raceiq/client-ui/label";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { useEffect, useRef, useState } from "react";
import { PreviewText } from "../PreviewText";
import { SectorTimes } from "../SectorTimes";
import { StepFrame } from "../StepFrame";

function SharedLapPreview({ name }: { name: string }) {
  return (
    <div>
      <PreviewText title={name || m.ob_preview_no_name()} detail="Brands Hatch, GT3" />
      <SectorTimes lapTime="1:24.318" />
    </div>
  );
}

export function ProfileStep() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const serverName = displaySettings.driverName ?? "";
  const [name, setName] = useState(serverName);
  const latestName = useRef(name);
  const committedName = useRef(serverName);
  useEffect(() => {
    latestName.current = name;
  }, [name]);
  useEffect(() => {
    if (serverName && !latestName.current) {
      setName(serverName);
      committedName.current = serverName;
    }
  }, [serverName]);
  useEffect(
    () => () => {
      const trimmed = latestName.current.trim();
      if (trimmed !== committedName.current) saveSettings.mutate({ driverName: trimmed });
    },
    [],
  ); // eslint-disable-line react-hooks/exhaustive-deps
  const handleBlur = () => {
    const trimmed = name.trim();
    if (trimmed !== committedName.current) {
      committedName.current = trimmed;
      saveSettings.mutate({ driverName: trimmed });
    }
  };
  return (
    <StepFrame title={m.ob_profile_title()} help={m.ob_profile_desc()} previewTitle={m.ob_preview_profile()} example preview={<SharedLapPreview name={name.trim()} />}>
      <div className="grid max-w-105 gap-2">
        <Label htmlFor="driver-name" className="text-app-subtext text-app-text">{m.ob_profile_name_label()}</Label>
        <Input
          id="driver-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={handleBlur}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          placeholder={m.ob_profile_name_placeholder()}
          className="h-11.5 !rounded-xl border-transparent bg-app-surface px-4 text-app-body dark:bg-app-surface"
        />
      </div>
    </StepFrame>
  );
}
