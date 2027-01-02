import { ScanText } from "lucide-react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@raceiq/client-ui/dialog";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { ScreenStandingsGameSchema, type ScreenStandingsGame, type ScreenStandingsState } from "@raceiq/shared/telemetry/live/screen-standings";
import { ScreenStandingsControls } from "./ScreenStandingsControls";
import { stateText } from "./state-text";
import { useBoardEdit } from "./useBoardEdit";
import { useScreenStandings } from "./useScreenStandings";

const STATUS_INTERVAL_MS = 5_000;
const NEEDS_DRIVER: ReadonlySet<ScreenStandingsState> = new Set(["needs-region", "unreadable", "capture-failed", "window-not-found"]);

/** Shown on the Live page while a game with a readable standings board runs on this PC. */
export function ScreenStandingsButton({ gameId }: { gameId: string | undefined }) {
  const game = ScreenStandingsGameSchema.safeParse(gameId);
  return game.success ? <StandingsDialog key={game.data} gameId={game.data} /> : null;
}

function StandingsDialog({ gameId }: { gameId: ScreenStandingsGame }) {
  const { settings, state, status } = useScreenStandings(gameId, STATUS_INTERVAL_MS);
  // Follows an edit after the dialog closes, so that the area saved in the game shows here.
  useBoardEdit(gameId);
  if (!status.data || status.data.state === "unsupported") return null;
  const hasStatusError = settings.enabled && status.isError;
  const needsDriver = hasStatusError || (state !== null && NEEDS_DRIVER.has(state));
  const dot = needsDriver ? "bg-status-warning" : state === "reading" || state === "practice" ? "bg-status-success" : null;
  const text = hasStatusError ? m.settings_standings_status_error() : stateText(state, gameId);
  const label = text ? `${m.settings_ocr_title()}: ${text}` : m.settings_ocr_title();
  return (
    <Dialog>
      <DialogTrigger render={<Button type="button" variant="app-ghost" aria-label={label} title={label} className="h-[38px] !rounded-full bg-app-card px-4 text-app-text hover:bg-app-card-raised" />}>
        <ScanText aria-hidden="true" />
        <span className="@max-[1399px]/workspace:sr-only">{m.settings_ocr_title()}</span>
        {dot && <span aria-hidden="true" className={`size-2 rounded-full ${dot}`} />}
      </DialogTrigger>
      <DialogContent size="md">
        <DialogHeader><DialogTitle>{m.settings_ocr_title()}</DialogTitle></DialogHeader>
        <ScreenStandingsControls gameId={gameId} gameName={tryGetGame(gameId)?.displayName ?? gameId} />
      </DialogContent>
    </Dialog>
  );
}
