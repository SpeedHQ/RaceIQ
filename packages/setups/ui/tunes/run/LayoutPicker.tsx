import type { GameId } from "@raceiq/shared/games/ids";
import { useState } from "react";
import type { Experiment } from "../../../contracts";
import { useTracksForGame } from "@raceiq/client-platform/hooks/catalog-queries";
import { m } from "@raceiq/client-platform/messages";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { Button } from "@raceiq/client-ui/button";
import { useSetExperimentTrack } from "../../queries/experiments";

export function LayoutPicker({ experiment, onChosen }: { experiment: Experiment; onChosen: () => void }) {
  const { data: tracks = [] } = useTracksForGame(experiment.gameId as GameId);
  const save = useSetExperimentTrack();
  const [trackId, setTrackId] = useState("");
  const normalize = (name: string) => name.toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const wanted = normalize(experiment.trackName ?? "");
  const sameTrack = tracks.filter((track) => wanted && normalize(track.name).includes(wanted));
  const options = (sameTrack.length > 0 ? sameTrack : tracks).map((track) => ({ value: String(track.id), label: [track.name, track.variant].filter(Boolean).join(" · ") }));

  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      <SearchSelect value={trackId} onChange={setTrackId} options={options} ariaLabel={m.experiment_run_layout_label()} placeholder={m.experiment_run_layout_label()} className="min-w-48" />
      <Button
        variant="app-primary"
        size="app-sm"
        disabled={!trackId || save.isPending}
        onClick={() => save.mutate({ experimentId: experiment.id, trackId }, { onSuccess: onChosen })}
      >
        {m.experiment_run_start()}
      </Button>
      {!trackId && <p className="w-full">{m.experiment_run_layout_label()}</p>}
      {save.isPending && <p className="w-full">{m.experiment_run_wait()}</p>}
      {save.error && <p className="w-full text-status-danger">{m.experiment_run_action_error()}</p>}
    </div>
  );
}
