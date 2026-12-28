import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { m } from "@raceiq/client-platform/messages";
import { acEvoSetupEditorAdapter, SetupTuneForm, useAcEvoCars } from "@raceiq/setups/ui";
import { SetupCarStage } from "../../../components/setup/SetupCarStage";
import { useCreateTune } from "@raceiq/client-platform/hooks/tunes";

function NewAcEvoTunePage() {
  const navigate = useNavigate();
  const createTune = useCreateTune();
  const { data: cars = [], isPending: carsPending } = useAcEvoCars();

  return (
    <div className="h-full">
      <div className="h-full min-w-0">
        {!carsPending && <SetupTuneForm
          gameId="ac-evo"
          cars={cars}
          title={m.setup_create_ac_evo_tune_title()}
          onCancel={() => navigate({ to: "/ac-evo/setups" })}
          onSubmit={(data) =>
            createTune.mutate(data, {
              onSuccess: () => navigate({ to: "/ac-evo/setups" }),
            })
          }
          isSubmitting={createTune.isPending}
          editor={{ adapter: acEvoSetupEditorAdapter, stage: SetupCarStage }}
        />}
      </div>
    </div>
  );
}

export const Route = createFileRoute("/ac-evo/setups/new")({
  component: NewAcEvoTunePage,
});
