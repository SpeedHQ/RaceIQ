import { m } from "@raceiq/client-platform/messages";
import { Badge } from "@raceiq/client-ui/badge";
import { Button } from "@raceiq/client-ui/button";
import type { LibraryTune, StartGameId } from "../../contracts/start";
import { hasGameSource } from "../tunes/start/useBaseSetup";

export function GameFileStatus({ gameId, tune }: { gameId: StartGameId; tune: LibraryTune }) {
  if (!tune.gameFile) return null;
  const [label, note] =
    tune.gameFile === "present"
      ? [m.setup_in_game_folder(), null]
      : tune.gameFile === "library-only"
        ? [m.setup_library_only(), m.setup_will_copy()]
        : [m.setup_cant_copy(), hasGameSource(gameId, tune) ? m.setup_edited_note() : m.experiment_no_game_file()];
  return (
    <span className="flex min-w-0 flex-col items-start gap-1">
      <Badge variant={tune.gameFile === "present" ? "success" : "neutral"} size="compact">
        {label}
      </Badge>
      {note && <span className="whitespace-normal text-app-caption text-app-text-muted">{note}</span>}
    </span>
  );
}

export function StartFromSetupButton({ gameId, tune, onStart }: { gameId: StartGameId; tune: LibraryTune; onStart: () => void }) {
  if (!tune.gameFile) return null;
  return (
    <Button type="button" variant="app-primary" size="app-sm" disabled={!hasGameSource(gameId, tune)} onClick={onStart}>
      {tune.gameFile === "present" ? m.setup_start_experiment() : m.setup_copy_and_start()}
    </Button>
  );
}
