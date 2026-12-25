import { createFileRoute, redirect } from "@tanstack/react-router";
import { TracksLogbook } from "@/components/logbook/TracksLogbook";
import { useRequiredGameId } from "@raceiq/client-platform/stores/game";

type TracksSearch = { track?: number; tab?: string };

function TracksRoute() {
  const gameId = useRequiredGameId();
  return <TracksLogbook key={gameId} gameId={gameId} />;
}

export const Route = createFileRoute("/$gameid/tracks/_list/")({
  validateSearch: (search: Record<string, unknown>): TracksSearch => ({
    track: search.track != null && search.track !== "" ? Number(search.track) : undefined,
    tab: typeof search.tab === "string" ? search.tab : undefined,
  }),
  beforeLoad: ({ params, search }) => {
    if (search.track == null || !Number.isFinite(search.track)) return;
    const base = `/${params.gameid}/tracks/${search.track}`;
    throw redirect({ to: search.tab && search.tab !== "info" ? `${base}/${search.tab}` : base, replace: true });
  },
  component: TracksRoute,
});
