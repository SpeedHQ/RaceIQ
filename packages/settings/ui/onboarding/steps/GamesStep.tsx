import { m } from "@raceiq/client-platform/messages";
import { Badge } from "@raceiq/client-ui/badge";
import { Switch } from "@raceiq/client-ui/switch";
import type { GameChoice } from "../useGameChoice";

export function GamesStep({ choice: { games, setChosen, saving, saveFailed } }: { choice: GameChoice }) {
  return (
    <div>
      <h2 id="onboarding-games-heading" className="mb-1 text-sm font-semibold text-app-text">{m.ob_games_title()}</h2>
      <p id="onboarding-games-description" className="mb-4 text-sm text-app-text-muted">{m.ob_games_desc()}</p>
      <ul aria-labelledby="onboarding-games-heading" aria-describedby="onboarding-games-description" className="divide-y divide-app-border rounded-md border border-app-border">
        {games.map(({ id, name, detected, chosen }) => (
          <li key={id} className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span id={`onboarding-game-${id}`} className="text-sm font-medium text-app-text">{name}</span>
              {detected && <Badge variant="success">{m.game_install_detected()}</Badge>}
            </div>
            <Switch aria-labelledby={`onboarding-game-${id}`} checked={chosen} disabled={saving} onCheckedChange={(checked) => setChosen(id, checked)} />
          </li>
        ))}
      </ul>
      <p role="status" className="mt-3 text-sm text-app-text-muted">{games.some(({ chosen }) => chosen) ? "" : m.ob_games_required()}</p>
      {saveFailed && <p role="alert" className="text-sm text-status-danger">{m.storage_save_failed()}</p>}
    </div>
  );
}
