import { m } from "@raceiq/client-platform/messages";
import { useEffect } from "react";
import { useGameStore } from "@raceiq/client-platform/stores/game";
import { useTelemetryStore, telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { useUiStore } from "@raceiq/client-platform/stores/ui";
import { Switch } from "@raceiq/client-ui/switch";

export type DevStateContentProps = {
  server: unknown | null;
  stores: { telemetry: unknown; game: unknown; ui: unknown; devTelemetry?: unknown };
  paused: boolean;
  onTogglePause: () => void;
};

export function DevStateContent({ server, stores, paused, onTogglePause }: DevStateContentProps) {
  return (
    <div className="flex flex-col h-full overflow-hidden p-2 gap-2">
      <div className="flex items-center justify-between">
        <span className="text-xs text-app-text-muted uppercase tracking-wider">{m.dev_state_title()}</span>
        <div className="flex items-center gap-2">
          <Switch size="sm" checked={paused} aria-label={paused ? m.dev_state_resume() : m.dev_state_pause()} onCheckedChange={() => onTogglePause()} />
          <span className="text-xs text-app-text-muted">{paused ? m.dev_state_resume() : m.dev_state_pause()}</span>
        </div>
      </div>
      <div className="flex gap-2 flex-1 min-h-0">
        <div className="flex-1 flex flex-col min-w-0">
          <div className="text-xs text-app-text-muted mb-1">{m.dev_state_server()}</div>
          <pre className="flex-1 overflow-auto text-xs font-mono bg-app-surface border border-app-border rounded p-2 text-app-text">{server ? JSON.stringify(server, (_key, value) => typeof value === "bigint" ? value.toString() : value, 2) : m.dev_state_waiting()}</pre>
        </div>
        <div className="flex-1 flex flex-col min-w-0">
          <div className="text-xs text-app-text-muted mb-1">{m.dev_state_store()}</div>
          <pre className="flex-1 overflow-auto text-xs font-mono bg-app-surface border border-app-border rounded p-2 text-app-text">{JSON.stringify(stores, (_key, value) => typeof value === "bigint" ? value.toString() : value, 2)}</pre>
        </div>
      </div>
    </div>
  );
}

export function DevStateViewer() {
  useEffect(() => telemetryStore.actions.acquireDevState(), []);
  useEffect(() => telemetryStore.actions.acquireLmuLiveContext(), []);
  const devState = useTelemetryStore((s) => s.devState);
  const devStatePaused = useTelemetryStore((s) => s.devStatePaused);
  const telemetry = useTelemetryStore((s) => s);
  const game = useGameStore((s) => s);
  const ui = useUiStore((s) => s);
  return <DevStateContent server={devState} stores={{ telemetry, game, ui }} paused={devStatePaused} onTogglePause={telemetryStore.actions.toggleDevStatePause} />;
}
