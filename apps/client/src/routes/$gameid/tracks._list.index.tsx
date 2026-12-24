import { createFileRoute, redirect } from "@tanstack/react-router";
import { TrackCircuits } from "@raceiq/tracks-catalogue/ui";

type TracksSearch = { track?: number; tab?: string };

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
  component: TrackCircuits,
});
