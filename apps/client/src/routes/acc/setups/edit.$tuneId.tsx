import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { m } from "@raceiq/client-platform/messages";
import { SetupTuneForm, useAccCars } from "@raceiq/setups/ui";
import { useUpdateTune } from "@raceiq/client-platform/hooks/tunes";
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

function EditAccTunePage() {
  const { tuneId } = Route.useParams();
  const navigate = useNavigate();
  const updateTune = useUpdateTune();
  const { data: cars = [] } = useAccCars();

  const { data: tune, isLoading } = useQuery<TuneRow>({
    queryKey: ["tune", tuneId],
    queryFn: async () => (await client.api.tunes[":id"].$get({ param: { id: String(tuneId) } })).json() as Promise<TuneRow>,
  });

  if (isLoading) return <div className="p-4 text-app-text-muted text-sm">{m.tuneedit_loading()}</div>;
  if (!tune) return <div className="p-4 text-app-text-muted text-sm">{m.tuneedit_not_found()}</div>;

  return (
    <div className="flex-1 overflow-auto">
      <div className="max-w-3xl mx-auto">
        <SetupTuneForm
          gameId="acc"
          cars={cars}
          title={m.tune_edit_title({ name: tune.name })}
          initialData={{
            name: tune.name,
            author: tune.author,
            carId: tune.carId,
            category: tune.category,
            description: tune.description,
            trackId: tune.trackId,
            settings: tune.settings,
          }}
          onCancel={() => navigate({ to: "/acc/setups" })}
          onSubmit={(data) => updateTune.mutate({ id: parseInt(tuneId, 10), ...data }, { onSuccess: () => navigate({ to: "/acc/setups" }) })}
          isSubmitting={updateTune.isPending}
        />
      </div>
    </div>
  );
}

export const Route = createFileRoute("/acc/setups/edit/$tuneId")({
  component: EditAccTunePage,
});
