import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { Label } from "@raceiq/client-ui/label";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { DEFAULT_GT7_UDP_PORT } from "@raceiq/shared/platform/runtime/display-settings";
import { useState } from "react";

export function GT7PortSettings() {
  const { displaySettings, settingsLoaded } = useSettings();
  const saveSettings = useSaveSettings();
  const [draft, setDraft] = useState<string | null>(null);
  const override = displaySettings.gt7UdpPortOverride;
  const saved = displaySettings.gt7UdpPort ?? DEFAULT_GT7_UDP_PORT;
  const value = override === undefined ? draft ?? String(saved) : String(override);
  const port = Number(value);
  const valid = /^\d+$/.test(value) && Number.isInteger(port) && port >= 1024 && port <= 65535;
  const disabled = !settingsLoaded || override !== undefined || saveSettings.isPending;
  return (
    <div className="mt-3 border-t border-app-border pt-3">
      <form className="flex max-w-xs items-end gap-3" onSubmit={event => {
        event.preventDefault();
        if (disabled || !valid || port === saved) return;
        saveSettings.mutate({ gt7UdpPort: port }, { onSuccess: () => setDraft(null) });
      }}>
        <div className="flex-1">
          <Label htmlFor="gt7-udp-port">{m.label_udp_port()}</Label>
          <Input id="gt7-udp-port" type="number" min={1024} max={65535} step={1}
            aria-describedby="gt7-udp-port-help" aria-invalid={!valid}
            disabled={disabled} value={value} onChange={event => { setDraft(event.target.value); saveSettings.reset(); }} />
        </div>
        <Button type="submit" disabled={disabled || !valid || port === saved}>
          {saveSettings.isPending ? m.common_saving() : saveSettings.isSuccess ? m.common_saved() : m.common_save()}
        </Button>
      </form>
      <p id="gt7-udp-port-help" className="mt-2 text-xs text-app-text-muted">
        {override === undefined ? m.settings_gt7_port_restart() : m.settings_gt7_port_override()}
      </p>
      {!valid && <p role="alert" className="mt-1 text-xs text-status-danger">{m.settings_port_range_error()}</p>}
      {saveSettings.isError && <p role="alert" className="mt-1 text-xs text-status-danger">{saveSettings.error.message}</p>}
    </div>
  );
}
