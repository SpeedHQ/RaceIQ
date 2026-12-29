import { m } from "@raceiq/client-platform/messages";
import { STUDIO_CAR_IMAGE_CLASS, useDashboardCar } from "@raceiq/client-platform/hooks/dashboard-cars";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { versionFigures } from "@raceiq/session-analyse/ui";
import type { ReactNode } from "react";
import type { Experiment, ExperimentGameId, ExperimentVersion } from "../../../contracts";
import { useExperimentVersions } from "../../queries/experiments";
import { CARD, PRIMARY_PILL, QUIET } from "../../tune/browser/styles";
import { useExperimentLaps } from "../useExperimentLaps";

const NO_VERSIONS: ExperimentVersion[] = [];
/** Below this the averages of two versions count as equal. */
const CLEAR_GAIN_S = 0.05;

export function useCarImage(gameId: ExperimentGameId, experiment: Experiment) {
  const car = useDashboardCar(gameId, experiment.carId, experiment.carId != null);
  const url = car?.imageUrl || car?.specs?.imageUrl;
  return url ? { url, studio: car?.studioImage === true } : null;
}

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="mb-2 text-app-detail text-app-text-muted">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** The picked experiment with what it brought so far: the gain is the active version against the first one. */
export function ExperimentDetail({ gameId, experiment, subtitle, nextStep, onOpen }: { gameId: ExperimentGameId; experiment: Experiment; subtitle: string; nextStep: string; onOpen: () => void }) {
  const { data: versions = NO_VERSIONS } = useExperimentVersions(experiment.id);
  const laps = useExperimentLaps(experiment.id, versions);
  const image = useCarImage(gameId, experiment);
  const first = versions.reduce<ExperimentVersion | null>((oldest, version) => (oldest && oldest.version <= version.version ? oldest : version), null);
  const average = (versionId: number | null | undefined) => versionFigures(laps.of(versionId).counted, undefined).averageS;
  const before = average(first?.id), after = average(experiment.headVersionId);
  const gain = before != null && after != null ? before - after : null;
  const lapCount = versions.reduce((count, version) => count + laps.of(version.id).laps.length, 0);
  return (
    <section aria-label={experiment.name} className={`${CARD} relative flex min-h-[340px] min-w-0 flex-col overflow-hidden px-5.5 pt-5 pb-6`}>
      {image && <img src={image.url} alt="" className={`absolute top-0 right-0 h-1/2 w-3/5 ${image.studio ? STUDIO_CAR_IMAGE_CLASS : "object-contain object-right p-5"}`} />}
      <div className="relative mt-auto">
        <h2 className="text-logbook-title-compact leading-tight font-semibold text-app-text [overflow-wrap:anywhere]">{experiment.name}</h2>
        <p className={QUIET}>{subtitle}</p>
        <dl className="mt-5 flex flex-wrap gap-x-10 gap-y-4">
          <Figure label={m.experiment_seconds_gained()}>
            {gain != null && gain >= CLEAR_GAIN_S ? <DotNumber value={gain.toFixed(2)} className="text-logbook-title-compact text-status-success" /> : <span className={QUIET}>{m.experiment_no_clear_gain()}</span>}
          </Figure>
          <Figure label={m.experiment_versions()}><DotNumber value={String(versions.length)} className="text-logbook-title-compact text-app-text" /></Figure>
          <Figure label={m.label_laps()}><DotNumber value={String(lapCount)} className="text-logbook-title-compact text-app-text" /></Figure>
        </dl>
        <div className="mt-5 flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <p className="text-app-detail text-app-text-muted">{m.experiment_col_next()}</p>
            <p className="text-app-text">{nextStep}</p>
          </div>
          <button type="button" className={PRIMARY_PILL} onClick={onOpen}>{m.chats_open_experiment()}</button>
        </div>
      </div>
    </section>
  );
}
