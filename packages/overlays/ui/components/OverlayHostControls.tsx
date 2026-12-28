import { useEffect, useState } from "react";
import {
  DEFAULT_OVERLAY_HIDE_HOTKEY,
  formatOverlayHotkey,
  isOverlayHideHotkey,
  OVERLAY_EDIT_HOTKEY,
  type OverlayHotkeyModifier,
} from "@raceiq/runtime-config/overlay-hide-hotkey";
import type { OverlayHost } from "../hooks/useOverlayHost";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Switch } from "@raceiq/client-ui/switch";

const KEY_CODE_PATTERN = /^(?:Key([A-Z])|Digit([0-9])|(F(?:[1-9]|1[0-9]|2[0-4])))$/;

function hotkeyFromEvent(event: React.KeyboardEvent): string | null {
  const match = KEY_CODE_PATTERN.exec(event.code);
  if (!match) return null;
  const modifiers = new Set<OverlayHotkeyModifier>();
  if (event.ctrlKey) modifiers.add("Ctrl");
  if (event.altKey) modifiers.add("Alt");
  if (event.shiftKey) modifiers.add("Shift");
  if (event.metaKey) modifiers.add("Super");
  return formatOverlayHotkey(modifiers, match[1] ?? match[2] ?? match[3]);
}

function HideHotkeyRow({ host }: { host: OverlayHost }) {
  const status = host.status;
  const [recording, setRecording] = useState(false);
  const [invalid, setInvalid] = useState<"modifier" | "reserved" | "key" | null>(null);
  const { suspendHideHotkey } = host;
  useEffect(() => {
    if (!recording) return;
    // The registered global shortcut swallows its key press before the page sees it, and would cycle the overlays.
    suspendHideHotkey(true);
    return () => suspendHideHotkey(false);
  }, [recording, suspendHideHotkey]);
  if (!status) return null;

  const stopRecording = () => {
    setRecording(false);
    setInvalid(null);
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") return stopRecording();
    if (event.key === "Control" || event.key === "Alt" || event.key === "Shift" || event.key === "Meta") return;
    const hotkey = hotkeyFromEvent(event);
    if (!hotkey) return setInvalid("key");
    if (hotkey === OVERLAY_EDIT_HOTKEY) return setInvalid("reserved");
    if (!isOverlayHideHotkey(hotkey)) return setInvalid("modifier");
    stopRecording();
    host.setHideHotkey(hotkey);
  };
  const errorText = invalid === "modifier" ? m.overlays_shell_hide_hotkey_needs_modifier()
    : invalid === "reserved" ? m.overlays_shell_hide_hotkey_reserved({ hotkey: OVERLAY_EDIT_HOTKEY })
      : invalid === "key" ? m.overlays_shell_hide_hotkey_bad_key()
        : host.hideHotkeyRejected ? m.overlays_shell_hide_hotkey_rejected()
          : null;
  const chip = "rounded border border-app-border bg-app-surface-alt px-1.5 py-0.5 font-mono text-xs text-app-text";

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-xs text-app-text-secondary">{m.overlays_shell_hide_hotkey_label()}</span>
        {recording
          ? (
            <kbd
              role="textbox"
              tabIndex={0}
              ref={(node) => node?.focus()}
              aria-label={m.overlays_shell_hide_hotkey_recording_label()}
              className={`${chip} outline-2 outline-offset-2 outline-app-accent`}
              onKeyDown={onKeyDown}
              onBlur={stopRecording}
            >
              {m.overlays_shell_hide_hotkey_recording()}
            </kbd>
          )
          : <kbd className={chip}>{status.hideHotkey}</kbd>}
        {recording
          ? <Button variant="app-outline" size="sm" onMouseDown={(event) => event.preventDefault()} onClick={stopRecording}>{m.overlays_shell_hide_hotkey_cancel()}</Button>
          : (
            <>
              <Button variant="app-outline" size="sm" disabled={host.isPending} onClick={() => setRecording(true)}>{m.overlays_shell_hide_hotkey_change()}</Button>
              <Button
                variant="app-outline"
                size="sm"
                disabled={host.isPending || status.hideHotkey === DEFAULT_OVERLAY_HIDE_HOTKEY}
                onClick={() => host.setHideHotkey(DEFAULT_OVERLAY_HIDE_HOTKEY)}
              >
                {m.overlays_shell_hide_hotkey_reset()}
              </Button>
            </>
          )}
      </div>
      {errorText ? <p role="alert" className="text-xs text-status-danger">{errorText}</p> : null}
      {!status.hideHotkeyRegistered ? <p role="alert" className="text-xs text-status-danger">{m.overlays_shell_hide_hotkey_unavailable()}</p> : null}
      <p className="text-xs text-app-text-muted">{m.overlays_shell_hide_hotkey_note()}</p>
    </div>
  );
}

export function OverlayHostControls({ host }: { host: OverlayHost }) {
  const status = host.status;
  if (!status) return null;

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
      <HideHotkeyRow host={host} />
      <p className="text-sm text-app-text">{m.overlays_shell_borderless_note()}</p>
      <p className="text-xs text-app-text-muted">{m.overlays_shell_focus_note()}</p>
      <p className="text-xs text-app-text-muted">{m.overlays_shell_remote_note()}</p>
    </section>
  );
}
