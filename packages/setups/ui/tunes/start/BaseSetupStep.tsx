import { setupFileFormat } from "@raceiq/shared/racing/setups/file-formats";
import { type DragEvent, type ReactNode, useRef, useState } from "react";
import { useSetupsHost } from "../../host";
import type { StartCar, StartGameId, StartTrackOption } from "../../../contracts/start";
import { setupFolderPath } from "./matching";
import { type BaseChoice, type BaseSetup, type BaseSource, hasGameSource } from "./useBaseSetup";

function SourceOption({ source, title, note, base, onPick, children }: { source: BaseSource; title: string; note: string; base: BaseSetup; onPick: () => void; children?: ReactNode }) {
  const selected = base.choice.source === source;
  return (
    <div className={`rounded-lg border p-3 ${selected ? "border-app-accent bg-app-accent/5" : "border-app-border"}`}>
      <label className="flex cursor-pointer items-start gap-2">
        <input type="radio" name="base-setup-source" className="mt-0.5" checked={selected} onChange={onPick} />
        <span className="min-w-0">
          <span className="block text-xs font-medium text-app-text">{title}</span>
          <span className="block break-words text-app-compact text-app-text-dim">{note}</span>
        </span>
      </label>
      {children && <div className="mt-2 min-w-0 pl-6">{children}</div>}
    </div>
  );
}

type Messages = ReturnType<typeof useSetupsHost>["m"];

function gameSourceNote(m: Messages, car: StartCar | undefined, track: StartTrackOption | undefined, matchCount: number, gameLabel: string): string {
  if (!car) return m.experiment_missing_car();
  if (!track) return m.experiment_missing_track();
  return matchCount ? m.experiment_base_game_count({ count: String(matchCount) }) : m.experiment_base_game_empty({ game: gameLabel });
}

function librarySourceNote(m: Messages, car: StartCar | undefined, tuneCount: number): string {
  if (!car) return m.experiment_missing_car();
  return tuneCount ? m.experiment_base_library_hint({ count: String(tuneCount) }) : m.experiment_base_library_empty();
}

function LibrarySource({ gameId, base, note, trackOptions, onPick }: { gameId: StartGameId; base: BaseSetup; note: string; trackOptions: StartTrackOption[]; onPick: () => void }) {
  const { SearchSelect, m } = useSetupsHost();
  const { choice } = base;
  return (
    <SourceOption source="library" title={m.experiment_base_library()} note={note} base={base} onPick={onPick}>
      {choice.source === "library" && base.tunes.length > 0 && (
        <SearchSelect
          ariaLabel={m.experiment_base_library()}
          placeholder={m.experiment_choose()}
          className="w-full"
          value={choice.tuneId == null ? "" : String(choice.tuneId)}
          onChange={(id) => base.choose({ source: "library", tuneId: Number(id) })}
          options={base.tunes.map((tune) => {
            const trackName = trackOptions.find((option) => option.trackId === tune.trackId)?.name;
            return { value: String(tune.id), label: trackName ? `${tune.name} · ${trackName}` : tune.name };
          })}
        />
      )}
      {choice.source === "library" && base.tune && !hasGameSource(gameId, base.tune) && <p className="mt-1 text-app-compact text-status-warning">{m.experiment_no_game_file()}</p>}
    </SourceOption>
  );
}

function FileSource({ gameId, base, onPick }: { gameId: StartGameId; base: BaseSetup; onPick: () => void }) {
  const { Button, m } = useSetupsHost();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const { extension, accept } = setupFileFormat(gameId);
  const { choice } = base;
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    void base.takeFile(event.dataTransfer.files?.[0]);
  };

  return (
    <div
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={drop}
      className={dragging ? "rounded-lg ring-2 ring-app-accent" : undefined}
    >
      <SourceOption source="file" title={m.experiment_base_file()} note={m.experiment_base_file_drop({ extension })} base={base} onPick={onPick}>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={inputRef}
            type="file"
            accept={accept}
            className="hidden"
            onChange={(event) => {
              void base.takeFile(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          <Button type="button" variant="app-outline" size="app-sm" onClick={() => inputRef.current?.click()}>
            {m.experiment_browse()}
          </Button>
          {choice.source === "file" && choice.file && <span className="min-w-0 break-all font-mono text-app-compact text-app-text">{choice.file.payload.fileName}</span>}
        </div>
      </SourceOption>
    </div>
  );
}

function BaseNotices({ base, submitLabel, onUseOriginal }: { base: BaseSetup; submitLabel: string; onUseOriginal: () => void }) {
  const { Button, m } = useSetupsHost();
  return (
    <>
      {base.savedAs && (
        <p role="status" className="break-all text-app-compact text-status-warning">
          {m.experiment_saved_as({ file: base.savedAs.fileName, action: submitLabel })}
        </p>
      )}
      {base.blockedFields && (
        <div role="alert" className="flex flex-col items-start gap-2 text-app-compact text-status-warning">
          <span>{m.experiment_edits_blocked({ fields: base.blockedFields.join(", ") })}</span>
          <Button type="button" variant="app-outline" size="app-sm" disabled={base.pending} onClick={onUseOriginal}>
            {m.experiment_use_original()}
          </Button>
        </div>
      )}
      {base.error && (
        <p role="alert" className="text-app-compact text-status-danger">
          {base.error}
        </p>
      )}
    </>
  );
}

export function BaseSetupStep({
  gameId,
  base,
  car,
  track,
  trackOptions,
  allowLater,
  submitLabel,
  onUseOriginal,
}: {
  gameId: StartGameId;
  base: BaseSetup;
  car: StartCar | undefined;
  track: StartTrackOption | undefined;
  trackOptions: StartTrackOption[];
  allowLater: boolean;
  submitLabel: string;
  onUseOriginal: () => void;
}) {
  const { SearchSelect, m } = useSetupsHost();
  const { gameLabel } = setupFileFormat(gameId);
  const { choice } = base;
  const expectedDir = base.setupFiles.data?.expectedDir;

  const gameNote = gameSourceNote(m, car, track, base.matches.length, gameLabel);
  const libraryNote = librarySourceNote(m, car, base.tunes.length);

  const layoutsFor = (folder: string) => trackOptions.filter((option) => option.folder === folder).map((option) => option.name).join(", ");

  const pick = (next: BaseChoice) => () => base.choose(next);

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {base.setupFiles.data && !base.setupFiles.data.baseDir && expectedDir && (
        <p className="break-all text-app-compact text-status-warning">{m.experiment_game_folder_missing({ path: setupFolderPath(expectedDir) })}</p>
      )}
      <SourceOption source="game" title={m.experiment_base_game()} note={gameNote} base={base} onPick={pick({ source: "game", path: base.matches.find((file) => !file.shared)?.absolutePath ?? null })}>
        {base.matches.length > 0 && (
          <SearchSelect
            ariaLabel={m.experiment_base_game()}
            placeholder={m.experiment_search_setups()}
            className="w-full"
            value={choice.source === "game" ? (choice.path ?? "") : ""}
            onChange={(path) => base.choose({ source: "game", path })}
            options={base.matches.map((file) => ({
              value: file.absolutePath,
              label: file.shared ? `${file.fileName} · ${m.experiment_shared_folder_label({ folder: file.trackName, layouts: layoutsFor(file.trackName) })}` : file.fileName,
            }))}
          />
        )}
      </SourceOption>
      <LibrarySource gameId={gameId} base={base} note={libraryNote} trackOptions={trackOptions} onPick={pick({ source: "library", tuneId: null })} />
      <FileSource gameId={gameId} base={base} onPick={pick({ source: "file", file: null })} />
      {allowLater && <SourceOption source="later" title={m.experiment_base_later()} note={m.experiment_base_later_hint()} base={base} onPick={pick({ source: "later" })} />}
      <BaseNotices base={base} submitLabel={submitLabel} onUseOriginal={onUseOriginal} />
    </div>
  );
}
