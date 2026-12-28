import { getGame } from "@raceiq/shared/games/registry";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { OpenRunCard } from "../run/OpenRunCard";
import { ExperimentGuideModal } from "../ExperimentGuideModal";
import { ExperimentTable } from "./ExperimentTable";
import { NewExperimentModal } from "./NewExperimentModal";
import { NewF1ExperimentModal } from "./NewF1ExperimentModal";
import { NewLmuExperimentModal } from "./NewLmuExperimentModal";
import type { ExperimentGameId } from "../../../contracts";
import { m } from "@raceiq/client-platform/messages";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { Button } from "@raceiq/client-ui/button";
import { useExperimentRun, useExperiments } from "../../queries/experiments";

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

export function ExperimentList({ gameId, onOpen }: { gameId: ExperimentGameId; onOpen: (id: number) => void }) {
  const { data: run } = useExperimentRun();
  const navigate = useNavigate();
  const { data: sessions = [], isLoading, isError } = useExperiments(gameId);
  const [creating, setCreating] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [search, setSearch] = useState("");
  const filteredSessions = searchSessions(sessions, search);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto p-3 @3xl/workspace:p-4">
      <div className="space-y-2">
        <div>
          <h1 className="text-app-title font-semibold text-app-text">{m.experiment_list_title()}</h1>
          <p className="mt-0.5 text-app-subtext text-app-text-dim">{m.experiment_list_description()}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <AppInput
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={m.experiment_search_placeholder()}
            aria-label={m.experiment_search_aria()}
            className="min-w-[200px] flex-1 @3xl/workspace:w-64 @3xl/workspace:flex-none"
          />
          <Button variant="app-outline" size="app-md" onClick={() => setGuideOpen(true)}>
            {m.experiment_guide()}
          </Button>
          <Button variant="app-primary" size="app-md" onClick={() => setCreating(true)}>
            {m.experiment_new_button()}
          </Button>
        </div>
      </div>
      {creating &&
        (gameId === "f1-2025" ? (
          <NewF1ExperimentModal
            onClose={() => setCreating(false)}
            onCreated={(id) => {
              setCreating(false);
              onOpen(id);
            }}
          />
        ) : gameId === "lmu" ? (
          <NewLmuExperimentModal
            onClose={() => setCreating(false)}
            onCreated={(id) => {
              setCreating(false);
              onOpen(id);
            }}
          />
        ) : (
          <NewExperimentModal
            gameId={gameId}
            onClose={() => setCreating(false)}
            onCreated={(id) => {
              setCreating(false);
              onOpen(id);
            }}
          />
        ))}
      {guideOpen && <ExperimentGuideModal onClose={() => setGuideOpen(false)} />}
      {run && run.state !== "ended" && (
        <OpenRunCard
          run={run}
          onOpen={() =>
            run.gameId === gameId
              ? onOpen(run.experimentId)
              : // eslint-disable-next-line @typescript-eslint/no-explicit-any
                navigate({ to: `/${getGame(run.gameId).routePrefix}/experiments/${run.experimentId}` } as any)
          }
        />
      )}
      {!isLoading && !isError && sessions.length === 0 ? (
        <div className="space-y-4 rounded-lg border border-app-border p-4">
          <h2 className="text-sm font-semibold text-app-text">{m.experiment_empty_title()}</h2>
          <ol className="grid gap-3 @3xl/workspace:grid-cols-3">
            {[
              [m.experiment_empty_step_pick(), m.experiment_empty_step_pick_note()],
              [m.experiment_empty_step_drive(), m.experiment_empty_step_drive_note()],
              [m.experiment_empty_step_compare(), m.experiment_empty_step_compare_note()],
            ].map(([title, note]) => (
              <li key={title}>
                <p className="text-app-detail font-semibold text-app-text">{title}</p>
                <p className="text-app-compact text-app-text-dim">{note}</p>
              </li>
            ))}
          </ol>
          <Button variant="app-primary" size="app-md" onClick={() => setCreating(true)}>
            {m.experiment_empty_create()}
          </Button>
        </div>
      ) : (
        <ExperimentTable sessions={filteredSessions} run={run ?? null} onOpen={onOpen} isLoading={isLoading} isError={isError} gameId={gameId} />
      )}
    </div>
  );
}
