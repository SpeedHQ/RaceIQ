import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { m } from "@raceiq/client-platform/messages";
import { SetupTuneForm, useAcEvoCars } from "@raceiq/setups/ui";
import { useUpdateTune, useUserTunes } from "@raceiq/client-platform/hooks/tunes";
import { SetupCarStage } from "../../../components/setup/SetupCarStage";
import { client } from "../../../lib/rpc";

interface TuneRow {
  name: string;
  author: string;
  carId: string;
  trackId: string | null;
  category: string;
  description: string;
  settings: Record<string, unknown>;
}

function EditAcEvoTunePage() {
  const { tuneId } = Route.useParams();
  const navigate = useNavigate();
  const updateTune = useUpdateTune();
  const { data: cars = [] } = useAcEvoCars();
  const { data: tunes = [] } = useUserTunes("ac-evo");

  const { data: tune, isLoading } = useQuery<TuneRow>({
    queryKey: ["tune", tuneId],
    queryFn: async () => (await client.api.tunes[":id"].$get({ param: { id: String(tuneId) } })).json() as Promise<TuneRow>,
  });

  if (isLoading) return <div className="p-4 text-app-text-muted text-sm">{m.tuneedit_loading()}</div>;
  if (!tune) return <div className="p-4 text-app-text-muted text-sm">{m.tuneedit_not_found()}</div>;

  return (
    <div className="h-full">
      <div className="h-full min-w-0">
        <SetupTuneForm
          gameId="ac-evo"
          cars={cars}
          title={`Edit: ${tune.name}`}
          initialData={{
            name: tune.name,
            author: tune.author,
            carId: tune.carId,
            category: tune.category,
            description: tune.description,
            trackId: tune.trackId,
            settings: tune.settings,
          }}
          onCancel={() => navigate({ to: "/ac-evo/setups" })}
          onSubmit={(data) => updateTune.mutate({ id: parseInt(tuneId, 10), ...data }, { onSuccess: () => navigate({ to: "/ac-evo/setups" }) })}
          isSubmitting={updateTune.isPending}
          stage={SetupCarStage}
          links={{
            otherSetups: tunes.filter((other) => other.carId === tune.carId && String(other.id) !== tuneId).map((other) => ({ id: String(other.id), name: other.name })),
            onOpenSetup: (id) => navigate({ to: "/ac-evo/setups/edit/$tuneId", params: { tuneId: id } }),
          }}
        />
      </div>
    </div>
  );
}

export const Route = createFileRoute("/ac-evo/setups/edit/$tuneId")({
  component: EditAcEvoTunePage,
});
