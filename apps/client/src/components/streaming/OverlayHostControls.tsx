import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useOverlayHost } from "@/hooks/useOverlayHost";
import { m } from "@/paraglide/messages";

export function OverlayHostControls() {
  const host = useOverlayHost();
  const status = host.status;
  if (!status) return null;
  if (status.state === "unsupported") {
    return <p role="note" className="text-xs text-app-text-muted">{m.overlays_shell_unsupported_note()}</p>;
  }

  const running = status.state === "running";
  const active = running || status.state === "starting";
  const stateText = status.state === "starting" ? m.overlays_shell_state_starting()
    : running ? m.overlays_shell_state_running()
      : status.state === "failed" ? m.overlays_shell_state_failed()
        : m.overlays_shell_state_stopped();

  return (
    <section className="space-y-2" aria-label={m.overlays_shell_title()}>
      <h3 className="text-sm font-semibold text-app-text">{m.overlays_shell_title()}</h3>
      <div className="flex flex-wrap items-center gap-3">
        {active
          ? <Button variant="app-outline" size="sm" disabled={host.isPending} onClick={host.stop}>{m.overlays_shell_stop()}</Button>
          : <Button variant="app-primary" size="sm" disabled={host.isPending} onClick={host.start}>{m.overlays_shell_start()}</Button>}
        <label className="flex items-center gap-2 text-xs text-app-text-secondary">
          <Switch checked={status.editing} disabled={!running || host.isPending} onCheckedChange={(value) => host.setEditing(value)} />
          {m.overlays_shell_edit()}
        </label>
        <span role="status" className={`text-xs ${status.state === "failed" ? "text-status-danger" : "text-app-text-muted"}`}>{stateText}</span>
        {status.state === "failed" ? <Button variant="app-outline" size="sm" disabled={host.isPending} onClick={host.start}>{m.overlays_shell_retry()}</Button> : null}
      </div>
      <p className="text-xs text-app-text-muted">{m.overlays_shell_focus_note()}</p>
      <p className="text-xs text-app-text-muted">{m.overlays_shell_remote_note()}</p>
    </section>
  );
}
