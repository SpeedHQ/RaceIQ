import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { m } from "@raceiq/client-platform/messages";
import { Badge } from "@raceiq/client-ui/badge";
import { getGame } from "@raceiq/shared/games/registry";
import type { GamePackError, GamePackStatus } from "@raceiq/shared/platform/runtime/version-info";

const STATE = {
  queued: { label: () => m.status_waiting(), variant: "neutral" },
  downloading: { label: () => m.game_packs_downloading_state(), variant: "info" },
  ready: { label: () => m.game_packs_ready(), variant: "success" },
  failed: { label: () => m.game_packs_failed(), variant: "danger" },
} as const;

const FAILURE: Record<GamePackError, () => string> = {
  network: () => m.game_packs_failed_network(),
  "not-found": () => m.game_packs_failed_not_found(),
  "invalid-archive": () => m.game_packs_failed_invalid(),
  disk: () => m.game_packs_failed_disk(),
};

function DownloadProgress({ name, progress }: { name: string; progress: NonNullable<GamePackStatus["progress"]> }) {
  const { receivedBytes, totalBytes } = progress;
  const percent = totalBytes > 0 ? Math.min(100, Math.floor((receivedBytes / totalBytes) * 100)) : 0;
  return (
    <div className="space-y-1">
      <div role="progressbar" aria-label={m.game_packs_progress_label({ game: name })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-1.5 overflow-hidden rounded-full bg-app-progress-track">
        <div className="h-full rounded-full bg-app-accent transition-[width]" style={{ width: `${percent}%` }} />
      </div>
      <p className="text-sm tabular-nums text-app-text-muted">{m.game_packs_downloading({ percent })}</p>
    </div>
  );
}

function GamePackRow({ pack }: { pack: GamePackStatus }) {
  const name = getGame(pack.gameId).displayName;
  const { label, variant } = STATE[pack.state];
  return (
    <li className="space-y-1 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="text-sm font-medium text-app-text">{name}</span>
        <span role="status"><Badge variant={variant}><span className="sr-only">{name}: </span>{label()}</Badge></span>
      </div>
      {pack.progress && <DownloadProgress name={name} progress={pack.progress} />}
      {pack.error && <p className="text-sm text-app-text-muted">{FAILURE[pack.error]()}</p>}
      {pack.usingOlderVersion && <p className="text-sm text-app-text-muted">{m.game_packs_older_in_use()}</p>}
    </li>
  );
}

/** Download status of each shown game's maps and images; nothing in builds that ship them. */
export function GamePackList() {
  const packs = useTelemetryStore((state) => state.versionInfo?.packs);
  if (!packs?.length) return null;
  return (
    <section aria-labelledby="game-packs-heading" className="mb-4">
      <h3 id="game-packs-heading" className="mb-2 text-sm font-medium text-app-text">{m.game_packs_title()}</h3>
      <ul className="divide-y divide-app-border rounded-md border border-app-border">
        {packs.map((pack) => <GamePackRow key={pack.gameId} pack={pack} />)}
      </ul>
    </section>
  );
}
