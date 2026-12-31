import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { useState } from "react";
import { OpenRunCard } from "../run/OpenRunCard";
import { ExperimentGuideModal } from "../ExperimentGuideModal";
import { PAGE_CLASS, PageHeader } from "../PageHeader";
import { useExperimentNavigation } from "../useExperimentNavigation";
import { ExperimentDetail, useCarImage } from "./ExperimentDetail";
import { NewExperimentModal } from "./NewExperimentModal";
import { NewF1ExperimentModal } from "./NewF1ExperimentModal";
import { NewLmuExperimentModal } from "./NewLmuExperimentModal";
import type { Experiment, ExperimentGameId } from "../../../contracts";
import { useAccCarName } from "@raceiq/client-platform/hooks/catalog-queries";
import { m } from "@raceiq/client-platform/messages";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { useExperimentRun, useExperiments } from "../../queries/experiments";
import { CARD, LIST_ROW, PAGE_PILL, PRIMARY_PILL, QUIET } from "../../tune/browser/styles";

type Sessions = NonNullable<ReturnType<typeof useExperiments>["data"]>;

function searchSessions(sessions: Sessions, search: string): Sessions {
  const normalizedSearch = search.trim().toLocaleLowerCase();
  if (!normalizedSearch) return sessions;
  return sessions.filter((session) =>
    [session.name, session.carName, session.trackName, session.baseSetupPath?.split(/[\\/]/).pop(), session.focus === "driver" ? m.experiment_focus_driver() : m.experiment_focus_setup()]
      .filter(Boolean)
      .some((value) => value!.toLocaleLowerCase().includes(normalizedSearch)),
  );
}

const NO_EXPERIMENTS: Sessions = [];

/** What the list alone knows. Null leaves the step to the laps of the picked experiment. */
function nextStep(experiment: Experiment, run: ExperimentRunView | null | undefined): string | null {
  if (run && run.state !== "ended" && run.experimentId === experiment.id) {
    const left = run.targetLaps - run.cleanLaps;
    return left > 0 ? m.experiment_next_finish({ count: left }) : m.experiment_next_open_run();
  }
  return experiment.gameId !== "f1-2025" && experiment.focus === "car" && experiment.headVersionId == null && !experiment.baseSetupPath ? m.experiment_next_add_setup() : null;
}

function NewExperiment({ gameId, onClose, onCreated }: { gameId: ExperimentGameId; onClose: () => void; onCreated: (id: number) => void }) {
  if (gameId === "f1-2025") return <NewF1ExperimentModal onClose={onClose} onCreated={onCreated} />;
  if (gameId === "lmu") return <NewLmuExperimentModal onClose={onClose} onCreated={onCreated} />;
  return <NewExperimentModal gameId={gameId} onClose={onClose} onCreated={onCreated} />;
}

function ExperimentRow({ gameId, experiment, subtitle, step, selected, onSelect }: { gameId: ExperimentGameId; experiment: Experiment; subtitle: string; step: string | null; selected: boolean; onSelect: () => void }) {
  const image = useCarImage(gameId, experiment);
  return (
    <li>
      <button type="button" aria-pressed={selected} onClick={onSelect} className={`flex w-full min-w-0 items-center gap-3.5 px-3 py-2.5 hover:bg-app-card-raised aria-pressed:bg-app-selected ${LIST_ROW}`}>
        <span className="flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-app-card-raised">{image && <img src={image.url} alt="" className={`h-full w-full ${image.studio ? "object-cover" : "object-contain"}`} />}</span>
        <span className="min-w-0 flex-1">
          <b className="block truncate font-semibold text-app-text" title={experiment.name}>{experiment.name}</b>
          <span className={`block truncate ${QUIET}`}>{subtitle}</span>
          {step && <span className="block truncate text-app-detail text-app-text">{step}</span>}
        </span>
        <span className={`shrink-0 text-right ${QUIET}`}>
          <span className="block">{experiment.focus === "driver" ? m.experiment_focus_driver() : m.experiment_focus_setup()}</span>
          <span className="block">{parseUtcTimestamp(experiment.updatedAt).toLocaleDateString()}</span>
        </span>
      </button>
    </li>
  );
}

function EmptyState({ onCreate }: { onCreate: () => void }) {
  const steps = [
    [m.experiment_empty_step_pick(), m.experiment_empty_step_pick_note()],
    [m.experiment_empty_step_drive(), m.experiment_empty_step_drive_note()],
    [m.experiment_empty_step_compare(), m.experiment_empty_step_compare_note()],
  ];
  return (
    <section className={`${CARD} grid justify-items-start gap-6 px-5.5 pt-5 pb-6`}>
      <h2 className="text-logbook-title-compact leading-tight font-semibold text-app-text">{m.experiment_empty_title()}</h2>
      <ol className="grid w-full gap-5 @3xl/workspace:grid-cols-3">
        {steps.map(([title, note]) => (
          <li key={title}>
            <p className="text-app-heading font-medium text-app-text">{title}</p>
            <p className={QUIET}>{note}</p>
          </li>
        ))}
      </ol>
      <button type="button" className={PRIMARY_PILL} onClick={onCreate}>{m.experiment_empty_create()}</button>
    </section>
  );
}

/** Every experiment of a game. The picked one stands large beside the list. */
export function ExperimentList({ gameId, onOpen }: { gameId: ExperimentGameId; onOpen: (id: number) => void }) {
  const { data: run } = useExperimentRun();
  const { openExperiment } = useExperimentNavigation();
  const accCarName = useAccCarName();
  const { data: experiments = NO_EXPERIMENTS, isLoading, isError } = useExperiments(gameId);
  const [dialog, setDialog] = useState<"new" | "guide" | null>(null);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const openRun = run && run.state !== "ended" ? run : null;
  const close = () => setDialog(null);

  const found = searchSessions(experiments, search).toSorted((a, b) => parseUtcTimestamp(b.updatedAt).getTime() - parseUtcTimestamp(a.updatedAt).getTime() || a.seq - b.seq);
  const selected = found.find(({ id }) => id === selectedId) ?? found.find(({ id }) => id === openRun?.experimentId) ?? found[0];
  const subtitle = ({ carName, trackName }: Experiment) => [gameId === "acc" ? accCarName(carName) : carName, trackName].filter(Boolean).join(", ");
  const empty = !isLoading && !isError && experiments.length === 0;

  return (
    <div className={PAGE_CLASS}>
      <PageHeader title={m.experiment_list_title()}>
        <AppInput type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={m.experiment_search_placeholder()} aria-label={m.experiment_search_aria()} className="h-[38px] w-60 max-w-full rounded-full border-transparent bg-app-card px-4" />
        <button type="button" className={PAGE_PILL} onClick={() => setDialog("guide")}>{m.experiment_guide()}</button>
        <button type="button" className={PRIMARY_PILL} onClick={() => setDialog("new")}>{m.experiment_new_button()}</button>
      </PageHeader>
      {openRun && <OpenRunCard run={openRun} onOpen={() => (openRun.gameId === gameId ? onOpen(openRun.experimentId) : openExperiment(openRun.gameId, openRun.experimentId))} />}
      {empty ? (
        <EmptyState onCreate={() => setDialog("new")} />
      ) : (
        <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-3.5 @min-[1000px]/workspace:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] @min-[1000px]/workspace:grid-rows-[minmax(0,1fr)]">
          {selected && <ExperimentDetail key={selected.id} gameId={gameId} experiment={selected} subtitle={subtitle(selected)} nextStep={nextStep(selected, run)} onOpen={() => onOpen(selected.id)} />}
          <section aria-label={m.experiment_list_title()} className={`${CARD} min-h-0 min-w-0 px-2.5 py-3 @min-[1000px]/workspace:overflow-y-auto @min-[1000px]/workspace:[scrollbar-width:thin]`}>
            {isError && <p role="alert" className="p-3 text-status-danger">{m.experiment_list_error()}</p>}
            {isLoading && <p className={`p-3 ${QUIET}`}>{m.experiment_list_loading()}</p>}
            {!isLoading && !isError && found.length === 0 && <p className={`p-3 ${QUIET}`}>{m.experiment_list_no_match()}</p>}
            <ul className="grid gap-1">
              {found.map((experiment) => <ExperimentRow key={experiment.id} gameId={gameId} experiment={experiment} subtitle={subtitle(experiment)} step={nextStep(experiment, run)} selected={experiment.id === selected?.id} onSelect={() => setSelectedId(experiment.id)} />)}
            </ul>
          </section>
        </div>
      )}
      {dialog === "new" && <NewExperiment gameId={gameId} onClose={close} onCreated={(id) => { close(); onOpen(id); }} />}
      {dialog === "guide" && <ExperimentGuideModal onClose={close} />}
    </div>
  );
}
