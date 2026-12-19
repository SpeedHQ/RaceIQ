import { Skeleton } from "@/components/ui/skeleton";
import { Card } from "@/components/ui/card";
import { Link } from "@tanstack/react-router";
import { m } from "@/paraglide/messages";
import type { GameStats } from "./types";

type GameKey = keyof GameStats;

const BRAND_CARDS: ReadonlyArray<{
  key: GameKey;
  gameId: string;
  route: "/fm23" | "/f125" | "/acc" | "/ac-evo" | "/iracing" | "/lmu" | "/ams2" | "/raceroom";
  name: string;
  logoSrc: string;
}> = [
  { key: "fm", gameId: "fm-2023", route: "/fm23", name: "Forza Motorsport", logoSrc: "/forza-logo.svg" },
  { key: "f1", gameId: "f1-2025", route: "/f125", name: "F1 2025", logoSrc: "/f1-logo.svg" },
  { key: "acc", gameId: "acc", route: "/acc", name: "Assetto Corsa Competizione", logoSrc: "/acc-logo.svg" },
  { key: "acEvo", gameId: "ac-evo", route: "/ac-evo", name: "Assetto Corsa Evo", logoSrc: "/acevo-logo.svg" },
  { key: "iracing", gameId: "iracing", route: "/iracing", name: "iRacing", logoSrc: "/iracing-logo.svg" },
  { key: "lmu", gameId: "lmu", route: "/lmu", name: "Le Mans Ultimate", logoSrc: "/lmu-logo.svg" },
  { key: "raceroom", gameId: "raceroom", route: "/raceroom", name: "RaceRoom Racing Experience", logoSrc: "" },
  { key: "ams2", gameId: "ams2", route: "/ams2", name: "Automobilista 2", logoSrc: "/ams2-logo.svg" },
];

function GameBrandCard({ game, stats, loading, error, selected }: { game: (typeof BRAND_CARDS)[number]; stats: GameStats[GameKey]; loading: boolean; error: boolean; selected: boolean }) {
  return (
    <Link
      to={selected ? "/" : game.route}
      data-game-brand={game.gameId}
      aria-busy={loading}
      aria-current={selected ? "page" : undefined}
      className="game-brand-card group block w-full min-w-0 max-w-52 rounded-lg active:translate-y-px focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent"
    >
      <Card variant="gradient" className={`relative h-full min-w-0 flex-row items-center gap-1.5 overflow-hidden rounded-lg p-2 font-normal transition-colors duration-150 motion-reduce:transition-none ${selected ? "border-app-accent" : "group-hover:border-app-border-hover"}`}>
        <span className="sr-only">{game.name}</span>
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-2 inset-y-1 flex items-center [mask-image:linear-gradient(to_right,black_20%,transparent_62%)]">
          {game.logoSrc ? <img src={game.logoSrc} alt="" className="h-[90%] w-[90%] object-contain object-left" /> : <span className="text-2xl font-bold">{game.name}</span>}
        </div>
        <div aria-hidden="true" className="h-14 w-18 shrink-0" />
        <dl className="relative z-10 grid min-w-0 flex-1 grid-cols-[minmax(max-content,1fr)_max-content] items-baseline gap-x-1 gap-y-1 text-right">
          <dt className="col-start-2 row-start-1 whitespace-nowrap text-app-compact font-normal text-app-text-muted">{m.label_laps()}</dt>
          <dd className="col-start-1 row-start-1 wrap-anywhere text-app-detail font-normal font-mono leading-snug tabular-nums text-app-text"><Skeleton loading={loading}>{error || (stats?.laps ?? 0) <= 0 ? "—" : stats?.laps}</Skeleton></dd>
          <dt className="col-start-2 row-start-2 whitespace-nowrap text-app-compact font-normal text-app-text-muted">{m.home_card_driven()}</dt>
          <dd className="col-start-1 row-start-2 wrap-anywhere text-app-detail font-normal font-mono leading-snug tabular-nums text-app-text"><Skeleton loading={loading}>{error || (stats?.laps ?? 0) <= 0 ? "—" : stats?.time}</Skeleton></dd>
        </dl>
      </Card>
    </Link>
  );
}

export function GameBrandCards({ gameStats, hiddenGames, loading = false, error = false, selectedGameId = null }: { gameStats: GameStats; hiddenGames: string[]; loading?: boolean; error?: boolean; selectedGameId?: string | null }) {
  return (
    <div className="grid min-w-0 grid-cols-1 justify-items-stretch gap-2 min-[420px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-6" aria-busy={loading}>
      {BRAND_CARDS.map((game) => (hiddenGames.includes(game.gameId) && selectedGameId !== game.gameId ? null : <GameBrandCard key={game.gameId} game={game} stats={gameStats[game.key]} loading={loading} error={error} selected={selectedGameId === game.gameId} />))}
    </div>
  );
}
