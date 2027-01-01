import { GAME_MARKS } from "@raceiq/client-platform/media/game-marks";
import { m } from "@raceiq/client-platform/messages";
import { Badge } from "@raceiq/client-ui/badge";
import { Switch } from "@raceiq/client-ui/switch";
import { StepFrame } from "../StepFrame";
import type { GameChoice } from "../useGameChoice";

export function GamesStep({ choice: { games, setChosen, saving, saveFailed } }: { choice: GameChoice }) {
  const chosenGames = games.filter(({ chosen }) => chosen);
  const preview = (
    <ul className="grid gap-3 text-2xl leading-[1.15] font-semibold tracking-tight text-app-text @min-[640px]/onboarding:text-3xl">
      {chosenGames.map(({ id, name }) => (
        <li key={id} className="flex items-center gap-4">
          <span className="flex h-9 w-14 shrink-0 items-center justify-center">
            {GAME_MARKS[id] && <img src={GAME_MARKS[id]} alt="" className="max-h-full max-w-full object-contain" />}
          </span>
          {name}
        </li>
      ))}
    </ul>
  );
  return (
    <StepFrame title={m.ob_games_title()} help={m.ob_games_desc()} previewTitle={m.label_games()} preview={preview}>
      <ul aria-label={m.ob_games_title()} className="space-y-1">
        {games.map(({ id, name, detected, chosen }) => (
          <li key={id} className="flex min-h-11 items-center justify-between gap-4">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span id={`onboarding-game-${id}`} className="text-app-body font-medium text-app-text">{name}</span>
              {detected && <Badge variant="success">{m.game_install_detected()}</Badge>}
            </div>
            <Switch aria-labelledby={`onboarding-game-${id}`} checked={chosen} disabled={saving} onCheckedChange={(checked) => setChosen(id, checked)} />
          </li>
        ))}
      </ul>
      <p role="status" className="text-app-subtext text-app-text-secondary empty:hidden">{chosenGames.length > 0 ? "" : m.ob_games_none()}</p>
      {saveFailed && <p role="alert" className="text-app-subtext text-status-danger">{m.storage_save_failed()}</p>}
    </StepFrame>
  );
}
