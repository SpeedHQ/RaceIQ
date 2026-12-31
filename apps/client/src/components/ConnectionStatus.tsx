import { m } from "@raceiq/client-platform/messages";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { deriveConnectionStatusView } from "./connection-status-logic";

interface Props {
  connected: boolean;
  packetsPerSec: number;
  forzaReceiving: boolean;
  labelClassName: string;
}

const DOT_CLASS: Record<"green" | "red" | "cyan" | "amber" | "dim", string> = {
  green: "status-dot-success",
  red: "status-dot-danger",
  cyan: "status-dot-info",
  amber: "status-dot-warning",
  dim: "status-dot-unavailable",
};

export function ConnectionStatus({ connected, packetsPerSec, forzaReceiving, labelClassName }: Props) {
  const detectedGame = useTelemetryStore((s) => s.serverStatus?.detectedGame);
  const view = deriveConnectionStatusView({ connected, forzaReceiving, detectedGame });

  // Localize the display text here (connection-status-logic stays pure/testable).
  // gameLabel is the game's display name (proper noun) — kept verbatim.
  let statusText: string;
  switch (view.statusKind) {
    case "disconnected":
      statusText = m.status_disconnected();
      break;
    case "server":
      statusText = m.status_server();
      break;
    case "receiving":
      statusText = view.gameLabel ?? m.status_receiving();
      break;
    case "waiting":
      statusText = view.gameLabel ? `${view.gameLabel} — ${m.status_waiting()}` : m.status_waiting();
      break;
  }

  const packetText = forzaReceiving && packetsPerSec > 0 ? `${m.browser_source()}: ${packetsPerSec} Hz` : null;
  const accessibleLabel = packetText ? `${statusText}. ${packetText}` : statusText;

  return (
    <div role="status" aria-label={accessibleLabel} className="flex min-h-8 items-center gap-3 pl-2.5">
      <span className="grid size-5 shrink-0 place-items-center">
        <span className={`size-2.5 rounded-full ${DOT_CLASS[view.dotColor]}`} />
      </span>
      <span className={`${labelClassName} text-xs`}>
        <span className="block font-medium text-app-text">{statusText}</span>
        {packetText && <span className="block font-mono tabular-nums text-app-text-muted">{packetText}</span>}
      </span>
    </div>
  );
}
