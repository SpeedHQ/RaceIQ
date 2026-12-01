import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
} from "react";
import {
  assignment,
  axleGuide,
  fittedModel,
  listModels,
  loadLibrary,
  modelDraft,
  neutralFit,
  saveAssignments,
  saveModelFit,
  type Assignment,
  type Model,
} from "./library";
import { FitPreview } from "./FitPreview";
import { ShrinkDialog } from "./ShrinkDialog";
import type { ModelMessages } from "./ModelSelector";

interface Car {
  id: string;
  name: string;
  class?: string;
}
interface Game<G extends string> {
  id: G;
  displayName: string;
}
type Cars<G extends string> = (game: G | null) => {
  data?: Car[];
  isError: boolean;
};
type Target = { game: string; car: string; label: string };
type Catalogs<G extends string> = (
  games: readonly Game<G>[],
) => readonly { data?: Car[]; isError: boolean }[];
type Picker = ComponentType<{
  value: string;
  options: { value: string; label: string }[];
  onChange: (id: string) => void;
  placeholder: string;
  ariaLabel: string;
  clearOnOpen: boolean;
  disabled?: boolean;
}>;
type Labels = ModelMessages &
  Record<
    | "model_align"
    | "model_other_games"
    | "model_current"
    | "model_apply_selected"
    | "model_drag_hint"
    | "model_choose_cars"
    | "label_car"
    | "common_loading"
    | "common_error"
    | "common_no_results"
    | "tune_no_cars_found",
    () => string
  >;
const control =
  "rounded border border-app-border bg-app-surface px-3 py-2 text-app-text";
const normalize = (name: string) =>
  name
    .toLowerCase()
    .replace(/\b(?:19|20)\d{2}\b/g, "")
    .replace(/[^\p{L}\p{N}]/gu, "");
function Numeric({
  label,
  value,
  min,
  max,
  onValue,
  placeholder,
  nudge,
  showStepper = false,
}: {
  label: string;
  value?: number;
  min: number;
  max: number;
  onValue: (n: number | undefined) => void;
  placeholder?: string;
  nudge?: number;
  showStepper?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    if (input.current && input.current.valueAsNumber !== value)
      input.current.value = value === undefined ? "" : String(value);
  }, [value]);
  function increment(direction: number) {
    const field = input.current;
    if (!field || !nudge) return;
    const start = field.value === "" ? Number(placeholder) : field.valueAsNumber;
    if (!Number.isFinite(start)) return;
    const next = Math.max(min, Math.min(max, Number((start + direction * nudge).toFixed(9))));
    field.value = String(next);
    onValue(next);
  }
  return (
    <div className="grid min-w-0 gap-1 text-sm">
      <label htmlFor={id}>{label}</label>
      <div className={showStepper ? "flex min-w-0" : undefined}>
      <input
        id={id}
        ref={input}
        required={!placeholder}
        type="number"
        step="any"
        min={min}
        max={max}
        placeholder={placeholder}
        className={control + " min-w-0 w-full"}
        onKeyDown={(e) => {
          if (!nudge || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
          e.preventDefault();
          increment(e.key === "ArrowUp" ? 1 : -1);
        }}
        onChange={(e) => {
          if (e.target.validity.valid)
            onValue(e.target.value === "" ? undefined : e.target.valueAsNumber);
        }}
      />
      {showStepper && ([-1, 1] as const).map(direction => (
        <button key={direction} type="button" aria-label={`${direction < 0 ? "Decrease" : "Increase"} ${label}`} onClick={() => increment(direction)}>
          {direction < 0 ? "−" : "+"}
        </button>
      ))}
      </div>
    </div>
  );
}
function Field({
  Select,
  label,
  ...props
}: {
  Select: Picker;
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid min-w-0 gap-1">
      <span className="text-sm">{label}</span>
      <Select {...props} clearOnOpen placeholder={label} ariaLabel={label} />
    </div>
  );
}
function Targets<G extends string>({
  games,
  useCatalogs,
  Select,
  targets,
  setTargets,
  current,
  source,
  m,
}: {
  games: Game<G>[];
  useCatalogs: Catalogs<G>;
  Select: Picker;
  targets: Target[];
  setTargets: (t: Target[]) => void;
  current: (game: string, car: string) => string;
  source?: Car;
  m: Labels;
}) {
  const catalogs = useCatalogs(games);
  const options = games.flatMap((g, i) =>
    (catalogs[i]?.data ?? []).map((c) => ({
      value: JSON.stringify([g.id, String(c.id)]),
      label: c.name + " · " + g.displayName,
      game: g.id,
      car: String(c.id),
      name: c.name,
    })),
  );
  const matches = source
    ? options.filter((o) => normalize(o.name) === normalize(source.name))
    : [];
  const includes = (t: Target) =>
    targets.some((s) => s.game === t.game && s.car === t.car);
  const rows = [...targets, ...matches.filter((o) => !includes(o))];
  return (
    <section className="grid gap-3">
      <Field
        Select={Select}
        label={m.model_choose_cars()}
        value=""
        options={options}
        onChange={(id) => {
          const t = options.find((o) => o.value === id);
          if (t && !includes(t)) setTargets([...targets, t]);
        }}
      />
      {catalogs.some((c) => c.isError) && (
        <p role="alert">
          {m.common_error()}:{" "}
          {games
            .filter((_, i) => catalogs[i]?.isError)
            .map((g) => g.displayName)
            .join(", ")}
        </p>
      )}
      {!options.length && (
        <p role="status">
          {catalogs.some((c) => !c.data && !c.isError)
            ? m.common_loading()
            : m.tune_no_cars_found()}
        </p>
      )}
      {rows.map((t) => (
        <label
          key={JSON.stringify([t.game, t.car])}
          className="flex items-center gap-2"
        >
          <input
            type="checkbox"
            checked={includes(t)}
            onChange={() =>
              setTargets(
                includes(t)
                  ? targets.filter((s) => s.game !== t.game || s.car !== t.car)
                  : [...targets, t],
              )
            }
          />
          {t.label} · {current(t.game, t.car)}
        </label>
      ))}
    </section>
  );
}
interface Props<G extends string> {
  games: Game<G>[];
  initialGame?: G;
  initialCar?: string;
  initialModel?: string;
  useCars: Cars<G>;
  useCatalogs: Catalogs<G>;
  reference: Model;
  Select: Picker;
  resolve: (g: G, car: Car) => Model;
  loadConfigs: () => Promise<void>;
  close: () => void;
  m: Labels;
}
export function LibraryAlignment<G extends string>(props: Props<G>) {
  const { initialGame, initialCar, useCars, resolve, loadConfigs, close, m } =
    props;
  const [loaded, setLoaded] = useState(false),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    Promise.all([loadConfigs(), loadLibrary()]).then(
      () => {
        if (active) setLoaded(true);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [loadConfigs]);
  const cars = useCars(initialGame ?? null);
  const car = initialCar
    ? (cars.data?.find((c) => String(c.id) === initialCar) ?? {
        id: initialCar,
        name: initialCar,
      })
    : undefined;
  return (
    <section aria-label={m.model_align()} className="fit-page">
      <header className="fit-breadcrumb">
        <span>Car models</span>
        <b>›</b>
        {m.model_align()}
        <button
          type="button"
          className={control + " cursor-pointer"}
          onClick={close}
        >
          {m.common_cancel()}
        </button>
      </header>
      {failed ? (
        <p role="alert">{m.common_error()}</p>
      ) : !loaded ? (
        <p role="status">{m.common_loading()}</p>
      ) : (
        <Editor
          key={JSON.stringify([initialGame, initialCar, props.initialModel])}
          {...props}
          car={car}
          base={initialGame && car ? resolve(initialGame, car) : undefined}
        />
      )}
    </section>
  );
}
function Editor<G extends string>({
  initialGame: game,
  car,
  base,
  reference,
  initialModel,
  games,
  Select,
  useCatalogs,
  m,
  close,
}: Props<G> & { car?: Car; base?: Model }) {
  const saved = game && car ? assignment(game, String(car.id)) : null;
  const [entries, setEntries] = useState(listModels),
    [file, setFile] = useState<File>(),
    [error, setError] = useState("");
  const initial = initialModel ?? saved?.id;
  const [draft, setDraft] = useState<Assignment | null>(() =>
    initial
      ? initial === saved?.id
        ? saved
        : modelDraft(initial)
      : null,
  );
  const [ready, setReady] = useState(false),
    [other, setOther] = useState(false),
    [targets, setTargets] = useState<Target[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const ground = useRef<(() => number | undefined) | null>(null);
  const patchFit = (patch: Partial<Assignment["fit"]>) =>
    setDraft((d) => d && { ...d, fit: { ...d.fit, ...patch } });
  const selected = entries.find((entry) => entry.id === draft?.id);
  const automatic = base ?? {
    ...reference,
    ...selected?.config,
  };
  const model = fittedModel(automatic, draft),
    valid = !draft || !!selected;
  const guides = (["front", "rear"] as const).map(axle => ({
    axle,
    ...axleGuide(automatic, selected?.config ?? {}, draft ?? { id: "", fit: neutralFit, outsideWidths: {} }, axle),
  }));
  const guidesValid = guides.every(g => g.outside >= 2 * g.tire);
  function editAxle(axle: "front" | "rear", dimension: "outside" | "tire", value?: number) {
    if (!draft) return;
    const { frontTrack, rearTrack, ...next } = draft;
    const outsideWidths = { ...draft.outsideWidths };
    if (!draft.outsideWidths) {
      for (const g of guides) {
        outsideWidths[g.axle] = g.outside;
        next[g.axle === "front" ? "frontTireWidth" : "rearTireWidth"] = g.tire;
        next[g.axle === "front" ? "frontTireRadius" : "rearTireRadius"] = g.radius;
      }
    }
    if (dimension === "outside") {
      outsideWidths[axle] = value;
      if (value !== undefined) next[axle === "front" ? "frontTireWidth" : "rearTireWidth"] = guides[axle === "front" ? 0 : 1]!.tire;
    } else {
      outsideWidths[axle] ??= guides[axle === "front" ? 0 : 1]!.outside;
      next[axle === "front" ? "frontTireWidth" : "rearTireWidth"] = value;
    }
    setDraft({ ...next, outsideWidths });
  }
  const destinations = other
    ? targets
    : game && car
      ? [{ game, car: String(car.id) }]
      : [];
  const count = destinations.length;
  const current = (g: string, id: string) => {
    const a = assignment(g, id);
    return a
      ? (entries.find((e) => e.id === a.id)?.name ??
          m.spectate_model_unavailable())
      : m.model_automatic();
  };
  const choose = (id: string) => {
    setError("");
    setDraft(!id ? null : id === saved?.id ? saved : modelDraft(id));
    setTargets([]);
    setOther(false);
  };
  return (
    <form
      className="fit-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid || (draft && (!ready || !guidesValid))) return;
        try {
          const button = (e.nativeEvent as SubmitEvent).submitter;
          if (button instanceof HTMLButtonElement && button.value === "model") {
            if (!selected?.config.importedBody || !draft) return;
            saveModelFit(draft);
          } else {
            if (!count) return;
            saveAssignments(destinations, draft);
          }
          close();
        } catch {
          setError(m.model_save_error());
        }
      }}
    >
      <div className="fit-pagehead">
        <div>
          <h1>Align car model</h1>
          <p>
            Set the wheel guides, then scale the model until its wheels match.
          </p>
        </div>
        <Field
          Select={Select}
          label={m.model_picker()}
          options={[
            ...(base ? [{ value: "", label: m.model_automatic() }] : []),
            ...entries.map((e) => ({ value: e.id, label: e.name })),
          ]}
          value={draft?.id ?? ""}
          onChange={choose}
        />
        <button
          type="button"
          className={control + " cursor-pointer"}
          onClick={() => input.current?.click()}
        >
          {m.model_import()}
        </button>
        <input
          hidden
          type="file"
          accept=".glb"
          ref={input}
          onChange={(e) => {
            setFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        {game && car && (
          <p className="text-sm">
            {car.name} · {m.model_current()}: {current(game, String(car.id))}
          </p>
        )}
      </div>
      <div className="fit-workspace">
        {!valid ? (
          <p role="alert">{m.spectate_model_unavailable()}</p>
        ) : (
          <>
            <FitPreview
              key={model.modelPath}
              model={model}
              fit={draft?.fit}
              update={(fit) => setDraft((d) => d && { ...d, fit })}
              onReady={setReady}
              labels={{
                top: m.model_top(),
                side: m.model_side(),
                front: m.model_front(),
              }}
              ground={ground}
              errorLabel={m.spectate_model_unavailable()}
            />
          </>
        )}
        <aside className="fit-inspector">
          <header>
            <strong>Alignment</strong>
            {draft && (
              <button
                type="button"
                onClick={() => setDraft({ id: draft.id, fit: neutralFit, outsideWidths: {}, useModelUnits: true })}
              >
                Reset all
              </button>
            )}
          </header>
          {draft && (
            <>
              <section className="fit-guides">
                <fieldset className="grid gap-2">
                  <legend>{m.model_guides()}</legend>
                  <Numeric label={m.model_wheelbase() + " (m)"} min={0.01} max={20}
                    value={draft.wheelbase} placeholder={String(automatic.halfWheelbase * 2)}
                    showStepper nudge={0.01} onValue={wheelbase => setDraft({ ...draft, wheelbase })} />
                  {guides.map(({ axle, outside, tire, defaultTire, defaultOutside, defaultRadius }) => {
                    const label = axle === "front" ? "Front" : "Rear";
                    const tireWidth = axle === "front" ? draft.frontTireWidth : draft.rearTireWidth;
                    const legacyTrack = axle === "front" ? draft.frontTrack : draft.rearTrack;
                    const radiusKey = axle === "front" ? "frontTireRadius" : "rearTireRadius";
                    return <Fragment key={axle}>
                      <Numeric label={`${label} width (outside tires) (m)`} min={2 * tire} max={22}
                        value={draft.outsideWidths?.[axle] ?? (legacyTrack === undefined ? undefined : outside)}
                        placeholder={String(draft.outsideWidths ? defaultOutside : outside)}
                        showStepper nudge={0.01} onValue={n => editAxle(axle, "outside", n)} />
                      <Numeric label={`${label} tire width (m)`} min={0.01} max={Math.min(2, outside / 2)}
                        value={tireWidth} placeholder={String(defaultTire)}
                        showStepper nudge={0.01} onValue={n => editAxle(axle, "tire", n)} />
                      <Numeric label={`${label} wheel radius (m)`} min={0.01} max={2}
                        value={draft[radiusKey]} placeholder={String(defaultRadius)}
                        showStepper nudge={0.01} onValue={n => setDraft({ ...draft, [radiusKey]: n })} />
                    </Fragment>;
                  })}
                  {!guidesValid && <p role="alert">Outside width must fit both tires without overlap.</p>}
                </fieldset>
              </section>
              <section>
                <h2>
                  Scale <small>Uniform</small>
                  <button type="button" onClick={() => patchFit({ scale: 1 })}>
                    Reset
                  </button>
                </h2>
                <div className="fit-scale">
                  <Numeric
                    label={m.model_scale() + " (%)"}
                    min={1}
                    max={10000}
                    nudge={0.1}
                    value={Number((draft.fit.scale * 100).toFixed(6))}
                    onValue={(n) =>
                      n !== undefined && patchFit({ scale: n / 100 })
                    }
                  />
                  {[-1, 1].map((d) => (
                    <button
                      key={d}
                      type="button"
                      aria-label={"Scale " + (d < 0 ? "−" : "+") + "0.1%"}
                      onClick={() =>
                        patchFit({
                          scale: Math.max(
                            0.01,
                            Math.min(100, draft.fit.scale + d * 0.001),
                          ),
                        })
                      }
                    >
                      {d < 0 ? "−" : "+"}0.1%
                    </button>
                  ))}
                </div>
                <input
                  type="range"
                  aria-label="Uniform scale"
                  min="25"
                  max="175"
                  step=".1"
                  value={draft.fit.scale * 100}
                  onChange={(e) => patchFit({ scale: +e.target.value / 100 })}
                />
              </section>
              {(["Position", "Rotation"] as const).map((name, i) => (
                <section key={name}>
                  <h2>
                    {name}
                    <button
                      type="button"
                      onClick={() =>
                        patchFit(
                          i
                            ? { roll: 0, yaw: 0, pitch: 0 }
                            : { x: 0, y: 0, z: 0 },
                        )
                      }
                    >
                      Reset
                    </button>
                  </h2>
                  <div className="fit-fields">
                    {(i
                      ? (["roll", "yaw", "pitch"] as const)
                      : (["x", "y", "z"] as const)
                    ).map((k, j) => (
                      <Numeric
                        key={k}
                        label={"XYZ"[j] + " (" + (i ? "°" : "m") + ")"}
                        min={i ? -360 : -20}
                        max={i ? 360 : 20}
                        value={draft.fit[k]}
                        onValue={(n) => n !== undefined && patchFit({ [k]: n })}
                      />
                    ))}
                  </div>
                  {i ? (
                    <div className="fit-quick">
                      {[-90, 90, 180].map((a) => (
                        <button
                          type="button"
                          key={a}
                          onClick={() =>
                            patchFit({ yaw: (draft.fit.yaw + a) % 360 })
                          }
                        >
                          {a > 0 ? "+" : ""}
                          {a}°
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p>Move relative to the fixed drivetrain.</p>
                  )}
                </section>
              ))}
              <section>
                <h2>Quick align</h2>
                <div className="fit-helpers">
                  <button
                    type="button"
                    onClick={() => patchFit({ x: 0, z: 0 })}
                  >
                    Center X / Z
                  </button>
                  <button
                    type="button"
                    disabled={!ready}
                    onClick={() => {
                      const y = ground.current?.();
                      if (y !== undefined)
                        patchFit({
                          y: Math.max(
                            -20,
                            Math.min(20, draft.fit.y - y - model.tireRadius),
                          ),
                        });
                    }}
                  >
                    Set on ground
                  </button>
                  <button
                    type="button"
                    disabled={!model.glbWheelbase || !model.bodyWheelbase}
                    onClick={() =>
                      patchFit({
                        scale: Math.max(
                          0.01,
                          Math.min(
                            100,
                            (model.halfWheelbase * 2) / model.bodyWheelbase!,
                          ),
                        ),
                      })
                    }
                  >
                    Fit wheelbase
                  </button>
                  <button
                    type="button"
                    onClick={() => patchFit({ pitch: 0, roll: 0 })}
                  >
                    Level body
                  </button>
                </div>
                {!model.glbWheelbase && (
                  <p>Axle spacing unknown for this model.</p>
                )}
              </section>
            </>
          )}
          <footer className="fit-actions">
            {selected?.config.importedBody && (
              <button
                type="submit"
                value="model"
                className={control + " w-fit cursor-pointer font-semibold disabled:opacity-50"}
                disabled={!valid || !ready || !guidesValid}
              >
                Save adjustments
              </button>
            )}
            {draft && (
              <>
                <button
                  type="button"
                  aria-expanded={other}
                  className={control + " w-fit cursor-pointer"}
                  onClick={() => {
                    if (!other && game && car)
                      setTargets([
                        {
                          game,
                          car: String(car.id),
                          label:
                            car.name +
                            " · " +
                            games.find((g) => g.id === game)?.displayName,
                        },
                      ]);
                    setOther(!other);
                  }}
                >
                  {m.model_choose_cars()}
                </button>
                {other && (
                  <Targets
                    games={games}
                    Select={Select}
                    useCatalogs={useCatalogs}
                    targets={targets}
                    setTargets={setTargets}
                    current={current}
                    source={car}
                    m={m}
                  />
                )}
              </>
            )}
            {error && <p role="alert">{error}</p>}
            <button
              className={
                control +
                " w-fit cursor-pointer font-semibold disabled:opacity-50"
              }
              disabled={!count || !valid || (!!draft && (!ready || !guidesValid))}
              type="submit"
            >
              {other || !car
                ? m.model_apply_selected() + " (" + count + ")"
                : m.model_apply()}
            </button>
          </footer>
        </aside>
      </div>
      <div className="fit-status">
        <span>
          {ready && valid
            ? "Model loaded"
            : valid
              ? "Model preview"
              : "Model unavailable"}{" "}
          · Y up / X forward
        </span>
        <small>
          W Move　 E Rotate　 R Scale　 F Fit　 Shift Fine adjustment
        </small>
      </div>
      {file && (
        <ShrinkDialog
          file={file}
          copyName={file.name.replace(/\.glb$/i, "")}
          m={m}
          close={() => setFile(undefined)}
          saved={(id) => {
            setEntries(listModels());
            choose(id);
            setFile(undefined);
          }}
        />
      )}
    </form>
  );
}
