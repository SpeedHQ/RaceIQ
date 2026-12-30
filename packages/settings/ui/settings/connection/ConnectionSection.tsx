import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { NativeSelect } from "@raceiq/client-ui/native-select";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

export function ConnectionSection() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const [udpPort, setUdpPort] = useState("5301");
  const [savedPort, setSavedPort] = useState<number | null>(null);
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (displaySettings.udpPort != null && savedPort === null) {
      setUdpPort(String(displaySettings.udpPort));
      setSavedPort(displaySettings.udpPort);
    }
  }, [displaySettings.udpPort, savedPort]);

  const port = Number.parseInt(udpPort, 10);
  const hasChanges = savedPort === null || port !== savedPort;

  async function handleSave() {
    const savePort = Number.parseInt(udpPort, 10);
    if (Number.isNaN(savePort) || savePort < 1024 || savePort > 65535) {
      setStatus("error");
      setErrorMsg(m.settings_port_range_error());
      return;
    }
    setStatus("saving");
    setErrorMsg("");
    try {
      await saveSettings.mutateAsync({ udpPort: savePort });
      setSavedPort(savePort);
      setStatus("saved");
      setTimeout(() => setStatus("idle"), 2000);
    } catch (err) {
      setStatus("error");
      setErrorMsg(err instanceof Error ? err.message : m.label_failed_to_save());
    }
  }

  return (
    <div className="space-y-9">
      <div className="space-y-6">
        <div className="space-y-2">
          <SettingRow
            id="udp-port"
            htmlFor="udp-port"
            label={m.label_udp_port()}
            help={<><p>{m.settings_connection_desc()}</p>{savedPort && <p>{m.settings_listening_on()} 0.0.0.0:{savedPort}</p>}</>}
          >
            <Input
              id="udp-port"
              type="number"
              min={1024}
              max={65535}
              value={udpPort}
              onChange={(e) => {
                setUdpPort(e.target.value);
                setStatus("idle");
              }}
              onKeyDown={(e) => e.key === "Enter" && handleSave()}
              className="w-28 tabular-nums"
              placeholder="5301"
            />
            <Button onClick={handleSave} disabled={status === "saving" || !hasChanges} variant={status === "saved" ? "secondary" : "default"} className="!rounded-full">
              {status === "saving" ? m.common_saving() : status === "saved" ? m.common_saved() : m.common_save()}
            </Button>
          </SettingRow>
          {status === "error" && <p className="text-app-detail text-status-danger">{errorMsg}</p>}
        </div>
        <SettingRow id="ws-refresh-rate" htmlFor="ws-refresh-rate" label={m.settings_live_refresh_rate()} help={m.settings_live_refresh_rate_desc()}>
          <NativeSelect id="ws-refresh-rate" value={displaySettings.wsRefreshRate ?? "60"} onChange={(e) => saveSettings.mutate({ wsRefreshRate: e.target.value })} className="w-32">
            {["60", "50", "40", "30"].map((hz) => <option key={hz} value={hz}>{hz} Hz</option>)}
          </NativeSelect>
        </SettingRow>
        <SettingRow id="render-fps-cap" htmlFor="render-fps-cap" label={m.settings_render_frame_cap()} help={m.settings_render_frame_cap_desc()}>
          <NativeSelect id="render-fps-cap" value={String(displaySettings.renderFpsCap ?? 60)} onChange={(e) => saveSettings.mutate({ renderFpsCap: Number(e.target.value) })} className="w-32">
            {[120, 90, 60, 45, 30, 15].map((fps) => <option key={fps} value={fps}>{fps} fps</option>)}
          </NativeSelect>
        </SettingRow>
      </div>
      <div className="space-y-3">
        <SetupGuide id="forza-guide" toggle={m.settings_forza_guide_toggle()} title={m.settings_forza_guide_title()} note={m.settingsguide_forza_note()}>
          <PlainSteps steps={[m.setupguide_forza_step1(), m.setupguide_forza_step2(), m.setupguide_forza_step3(), m.setupguide_data_out_on()]} />
          <li>
            {m.setupguide_data_out_ip()} <code className={CODE}>192.168.1.x</code> ).
            <SamePcHint />
          </li>
          <li>
            {m.setupguide_data_out_port()} <code className={CODE}>{udpPort || "5301"}</code> {m.settingsguide_match_port_above()}
          </li>
          <li>{m.setupguide_data_out_packet_format()}</li>
        </SetupGuide>
        <SetupGuide id="f1-guide" toggle={m.settings_f1_guide_toggle()} title={m.settings_f1_guide_title()} note={m.settingsguide_f1_note()}>
          <PlainSteps steps={[m.setupguide_f1_step1(), m.setupguide_f1_step2(), m.setupguide_udp_telemetry_on(), m.setupguide_udp_broadcast_off()]} />
          <li>
            {m.setupguide_udp_ip()}
            <SamePcHint />
          </li>
          <li>
            {m.setupguide_udp_port()} <code className={CODE}>{udpPort || "5300"}</code> {m.settingsguide_match_port_above()}
          </li>
          <li>{m.setupguide_udp_send_rate()}</li>
          <li>{m.setupguide_udp_format()}</li>
        </SetupGuide>
      </div>
    </div>
  );
}

const CODE = "rounded bg-app-selected px-1 py-0.5 text-app-text";

function PlainSteps({ steps }: { steps: string[] }) {
  return steps.map((step) => <li key={step}>{step}</li>);
}

function SamePcHint() {
  return <p className="mt-1">{m.settingsguide_same_pc_running()} <code className={CODE}>127.0.0.1</code></p>;
}

function SetupGuide({ id, toggle, title, note, children }: { id: string; toggle: string; title: string; note: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <SettingGroup id={id}>
      <Button variant="app-ghost" className="!whitespace-normal !px-0 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight aria-hidden="true" className={`size-4 transition-transform ${open ? "rotate-90" : ""}`} />
        {toggle}
      </Button>
      {open && (
        <div className="space-y-3 rounded-lg bg-app-card-raised p-4 text-app-detail text-app-text-secondary">
          <h3 className="text-app-subtext font-semibold text-app-text">{title}</h3>
          <ol className="list-inside list-decimal space-y-2.5">{children}</ol>
          <p className="text-status-warning"><span className="font-semibold">{m.setupguide_note_label()}</span> {note}</p>
        </div>
      )}
    </SettingGroup>
  );
}
