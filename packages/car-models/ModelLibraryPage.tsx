import { useEffect, useRef, useState, type ReactNode } from "react";
import { ShrinkDialog, type ShrinkLabels } from "./ShrinkDialog";
import { ModelPreview } from "./ModelPreview";
import { OnlineModelSearch, type SearchLabels } from "./OnlineModelSearch";
import { assignedCars, listModels, loadLibrary, type LibraryModel } from "./library";

interface Labels extends ShrinkLabels, SearchLabels {
  model_library: () => string;
  model_builtin_group: () => string;
  model_personal_group: () => string;
  model_empty_library: () => string;
  model_applied_to: () => string;
  model_open: () => string;
  common_close: () => string;
  common_loading: () => string;
  model_import: () => string;
  label_importing: () => string;
  model_file_error: () => string;
  model_save_error: () => string;
}

const action = "cursor-pointer rounded border border-app-border px-3 py-2 text-sm font-medium text-app-text hover:border-app-accent focus-visible:outline-app-accent disabled:opacity-50";

function PreviewDialog({ model, m, close }: { model: LibraryModel; m: Labels; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [ready, setReady] = useState<boolean>();
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      onClose={close}
      aria-labelledby="model-preview-name"
      className="m-auto w-[min(42rem,94vw)] rounded-lg border border-app-border bg-app-surface text-app-text backdrop:bg-black/60"
    >
      <header className="flex items-center justify-between gap-4 p-4">
        <h2 id="model-preview-name" className="min-w-0 break-words text-lg font-semibold">
          {model.name}
        </h2>
        <button type="button" className={action} onClick={() => dialog.current?.close()}>
          {m.common_close()}
        </button>
      </header>
      <ModelPreview source={model.config.modelPath!} label={model.name} onReady={setReady} />
      {ready === undefined && (
        <p role="status" className="p-4">
          {m.common_loading()}
        </p>
      )}
      {ready === false && (
        <p role="alert" className="p-4">
          {m.spectate_model_unavailable()}
        </p>
      )}
    </dialog>
  );
}

export function ModelLibraryPage({
  m,
  loadConfigs,
  alignButton,
  carName,
}: {
  m: Labels;
  alignButton: (model: LibraryModel, disabled: boolean) => ReactNode;
  carName: (game: string, car: string) => ReactNode;
  loadConfigs: () => Promise<void>;
}) {
  const [applications] = useState(assignedCars);
  const [models, setModels] = useState(listModels);
  const [draft, setDraft] = useState<{ file: File; name: string }>();
  const [preview, setPreview] = useState<LibraryModel>();
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let active = true;
    void Promise.all([loadConfigs(), loadLibrary()])
      .then(() => {
        if (active) {
          setModels(listModels());
          setLoaded(true);
        }
      })
      .catch(() => {
        if (active) setError(m.model_save_error());
      });
    return () => {
      active = false;
    };
  }, [loadConfigs, m]);
  async function optimiseModel(model: LibraryModel) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(model.config.modelPath!);
      if (!response.ok) throw Error();
      const file = new File([await response.blob()], model.name + ".glb");
      setDraft({ file, name: model.name + " (" + m.model_output() + ")" });
    } catch {
      setError(m.model_file_error());
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mx-auto w-full max-w-5xl space-y-6 p-4 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold text-app-text">{m.model_library()}</h1>
        <button
          type="button"
          disabled={busy}
          onClick={() => input.current?.click()}
          className="cursor-pointer rounded border border-app-border bg-app-surface px-4 py-2 text-sm font-semibold text-app-text hover:border-app-accent disabled:opacity-50"
        >
          {busy ? m.label_importing() : m.model_import()}
        </button>
        <input
          ref={input}
          hidden
          type="file"
          accept=".glb"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) {
              setError("");
              setDraft({ file, name: file.name.replace(/\.glb$/i, "") });
            }
          }}
        />
      </header>
      <OnlineModelSearch m={m} />
      {error && (
        <p role="alert" className="text-sm text-app-text">
          {error}
        </p>
      )}
      {[false, true].map((imported) => {
        const group = models.filter((model) => Boolean(model.config.importedBody) === imported);
        const heading = imported ? m.model_personal_group() : m.model_builtin_group();
        return (
          <section key={heading} aria-label={heading} className="space-y-2">
            <h2 className="text-lg font-semibold text-app-text">{heading}</h2>
            {group.length > 0 ? (
              <ul className="divide-y divide-app-border overflow-hidden rounded-lg border border-app-border bg-app-surface">
                {group.map((model) => (
                  <li key={model.id} className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 break-words">
                      <span className="font-semibold text-app-text">{model.name}</span>
                      {applications.has(model.id) ? (
                        <details className="text-sm">
                          <summary className="cursor-pointer">
                            {m.model_applied_to()} ({applications.get(model.id)!.length})
                          </summary>
                          <ul>
                            {applications.get(model.id)!.map((target) => (
                              <li key={JSON.stringify(target)}>{carName(target.game, target.car)}</li>
                            ))}
                          </ul>
                        </details>
                      ) : (
                        <p className="text-sm text-app-text-secondary">{m.model_applied_to()} (0)</p>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-2">
                      <button type="button" className={`${action} bg-app-bg`} disabled={busy} onClick={() => setPreview(model)}>
                        {m.model_open()}
                      </button>
                      {alignButton(model, busy || !loaded)}
                      <button type="button" className={action} disabled={busy} onClick={() => void optimiseModel(model)}>
                        {m.model_optimise()}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-app-text-secondary">{loaded && imported ? m.model_empty_library() : !error && m.common_loading()}</p>
            )}
          </section>
        );
      })}
      {preview && <PreviewDialog key={preview.id} model={preview} m={m} close={() => setPreview(undefined)} />}
      {draft && (
        <ShrinkDialog
          file={draft.file}
          copyName={draft.name}
          m={m}
          close={() => setDraft(undefined)}
          saved={() => {
            setModels(listModels());
            setDraft(undefined);
          }}
        />
      )}
    </section>
  );
}
