import { getSchemaForGame, readSetupSection } from "@raceiq/shared/racing/setups/schema";
import { useEffect, useMemo, useState } from "react";
import type { ComponentType } from "react";
import { AcEvoSetupContent } from "./AcEvoSetupContent";
import type { SetupEditorAdapter } from "./setup-editor-adapter";
import type { SetupStageProps } from "./setup-parts";
import type { SetupEditorFrame } from "./SetupEditor";
import type { GameId } from "@raceiq/shared/games/ids";
import { FillForm } from "./FillForm";
import { useTracksForGame } from "@raceiq/client-platform/hooks/catalog-queries";
import { m } from "@raceiq/client-platform/messages";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { Button } from "@raceiq/client-ui/button";
export interface SetupTuneData {
  gameId: GameId;
  name: string;
  author: string;
  carId: string;
  trackId: string | null;
  category: string;
  description: string;
  settings: Record<string, unknown>;
}

export interface CategoryOption {
  value: string;
  label: string;
}

// The four in-game ACC setup types plus a wet flag. Matches the four session
// categories Kunos exposes in the setup menu.
function accCategories(): CategoryOption[] {
  return [
    { value: "qualifying", label: m.setup_tune_category_qualifying() },
    { value: "race", label: m.setup_tune_category_race() },
    { value: "safe", label: m.setup_tune_category_safe() },
    { value: "wet", label: m.setup_tune_category_wet() },
  ];
}

// AC EVO covers road and track driving, so the categories include a broader
// mix than ACC's four in-game types.
function acEvoCategories(): CategoryOption[] {
  return [
    { value: "qualifying", label: m.setup_tune_category_qualifying() },
    { value: "race", label: m.setup_tune_category_race() },
    { value: "endurance", label: m.setup_tune_category_endurance() },
    { value: "safe", label: m.setup_tune_category_safe_baseline() },
    { value: "wet", label: m.setup_tune_category_wet() },
    { value: "trackday", label: m.setup_tune_category_track_day() },
    { value: "road", label: m.setup_tune_category_road() },
  ];
}

export function getCategoriesForGame(gameId: GameId): CategoryOption[] {
  if (gameId === "acc") return accCategories();
  if (gameId === "ac-evo") return acEvoCategories();
  return [{ value: "circuit", label: m.setup_tune_category_circuit() }];
}

interface SetupDetails {
  name: string;
  author: string;
  carId: string | null;
  trackId: string | null;
  category: string;
  description: string;
}

function savedDetails(initialData: Partial<SetupTuneData> | undefined, defaultCategory: string): SetupDetails {
  return {
    name: initialData?.name ?? "",
    author: initialData?.author ?? m.setup_tune_default_author(),
    carId: initialData?.carId ?? null,
    trackId: initialData?.trackId ?? null,
    category: initialData?.category ?? defaultCategory,
    description: initialData?.description ?? "",
  };
}

function detailsDiffer(current: SetupDetails, saved: SetupDetails): boolean {
  return (Object.keys(saved) as (keyof SetupDetails)[]).some((key) => current[key] !== saved[key]);
}

/** Structured ACC / AC Evo setup editor. */
export function SetupTuneForm({
  gameId,
  cars,
  initialData,
  onSubmit,
  onCancel,
  title,
  isSubmitting,
  editor,
  links,
}: {
  gameId: GameId;
  cars: { id: string; name: string }[];
  initialData?: Partial<SetupTuneData>;
  onSubmit: (data: SetupTuneData) => void;
  onCancel: () => void;
  title: string;
  isSubmitting: boolean;
  /** Opens the full-page editor; the app supplies the 3D stage because it owns car models. */
  editor?: { adapter: SetupEditorAdapter; stage: ComponentType<SetupStageProps> };
  /** Where the full-page editor's setup menu leads. */
  links?: Pick<SetupEditorFrame, "otherSetups" | "onOpenSetup">;
}) {
  const { data: tracks = [] } = useTracksForGame(gameId);
  const categories = getCategoriesForGame(gameId);
  const schema = useMemo(() => getSchemaForGame(gameId), [gameId]);
  const defaultCategory = categories[0]?.value ?? "race";
  const saved = savedDetails(initialData, defaultCategory);

  const [trackId, setTrackId] = useState(saved.trackId);
  const [name, setName] = useState(saved.name);
  const [author, setAuthor] = useState(saved.author);
  const [carId, setCarId] = useState(saved.carId);
  const selectedCarId = carId ?? cars[0]?.id ?? null;
  const [category, setCategory] = useState(saved.category);
  const [description, setDescription] = useState(saved.description);
  // Structured-form state: keep a live settings object the fill-form mutates.
  const [settings, setSettings] = useState<Record<string, unknown>>(() => initialData?.settings ?? {});

  useEffect(() => {
    if (!initialData) return;
    const details = savedDetails(initialData, defaultCategory);
    setName(details.name);
    setAuthor(details.author);
    setCarId(details.carId);
    setCategory(details.category);
    setDescription(details.description);
    setTrackId(details.trackId);
    const next = initialData.settings ?? {};
    setSettings(next);
  }, [initialData, defaultCategory]);

  const coveredSections = useMemo(
    () => gameId === "ac-evo" ? 0 : schema.reduce((count, section) => count + (readSetupSection(settings, section) ? 1 : 0), 0),
    [gameId, settings, schema],
  );

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (selectedCarId == null) return;
    onSubmit({ gameId, name, author, carId: selectedCarId, trackId, category, description, settings });
  };

  const fields = (
    <>
        <label className="min-w-0 space-y-2">
          <span className="text-xs font-medium text-app-text-muted">{m.tune_form_name()}</span>
          <AppInput type="text" value={name} onChange={(e) => setName(e.target.value)} required className="h-8 w-full py-1" />
        </label>

        <label className="min-w-0 space-y-2">
          <span className="text-xs font-medium text-app-text-muted">{m.label_author()}</span>
          <AppInput type="text" value={author} onChange={(e) => setAuthor(e.target.value)} required className="h-8 w-full py-1" />
        </label>

        <label className="min-w-0 space-y-2">
          <span className="text-xs font-medium text-app-text-muted">{m.label_car()}</span>
          <SearchSelect
            value={selectedCarId == null ? "" : String(selectedCarId)}
            onChange={setCarId}
            options={cars.map((car) => ({ value: String(car.id), label: car.name }))}
            fallbackLabel={selectedCarId != null && !cars.some((car) => car.id === selectedCarId) ? `Car ${selectedCarId}` : undefined}
            ariaLabel={m.label_car()}
            placeholder={m.analyse_search_cars()}
            className="h-8 w-full min-w-0 text-sm"
          />
        </label>

        <label className="min-w-0 space-y-2">
          <span className="text-xs font-medium text-app-text-muted">{m.label_track()}</span>
          <SearchSelect
            value={trackId == null ? "" : String(trackId)}
            onChange={(value) => setTrackId(value || null)}
            options={[
              { value: "", label: m.setup_any_track() },
              ...tracks.map((track) => ({
                value: String(track.id),
                label: gameId === "ac-evo" && track.variant ? `${track.name} - ${track.variant}` : track.name,
              })),
            ]}
            fallbackLabel={trackId != null && !tracks.some((track) => track.id === trackId) ? `Track ${trackId}` : undefined}
            ariaLabel={m.label_track()}
            placeholder={m.analyse_search_tracks()}
            className="h-8 w-full min-w-0 text-sm"
          />
        </label>

        <label className="min-w-0 space-y-2">
          <span className="text-xs font-medium text-app-text-muted">{m.label_category()}</span>
          <SearchSelect
            value={category}
            onChange={setCategory}
            options={categories}
            ariaLabel={m.label_category()}
            placeholder={m.label_category()}
            className="h-8 w-full min-w-0 text-sm"
          />
        </label>

        <label className="space-y-2 sm:col-span-2">
          <span className="text-xs font-medium text-app-text-muted">{m.tune_form_description()}</span>
          <AppInput type="text" value={description} onChange={(e) => setDescription(e.target.value)} className="h-8 w-full py-1" />
        </label>
    </>
  );

  const detailsUnsaved = initialData != null && detailsDiffer({ name, author, carId, trackId, category, description }, saved);

  const setKnob = (knob: string, value: number | undefined) => setSettings((previous) => {
    const next = { ...previous };
    if (value === undefined) delete next[knob];
    else next[knob] = value;
    return next;
  });

  if (editor) return (
    <form onSubmit={handleSubmit} className="h-full">
      <AcEvoSetupContent settings={settings} carId={selectedCarId} onChange={setKnob} editor={{
        ...links,
        ...editor,
        name,
        savedSettings: initialData?.settings,
        detailsUnsaved,
        canSave: !!name && selectedCarId != null && !isSubmitting,
        saving: isSubmitting,
        onCancel,
        details: <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">{fields}</div>,
      }} />
    </form>
  );

  return (
    <form onSubmit={handleSubmit} className="flex flex-col min-h-full">
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-app-border bg-app-bg py-3 pr-4">
        <Button variant="app-ghost" size="app-sm" onClick={onCancel}>
          &larr;
        </Button>
        <h2 className="min-w-0 flex-1 text-base font-semibold text-app-text">{title}</h2>
        <div className="flex items-center gap-2 ml-auto">
          <Button variant="app-outline" size="app-sm" onClick={onCancel}>
            {m.common_cancel()}
          </Button>
          <Button type="submit" variant="app-primary" size="app-sm" disabled={!name || selectedCarId == null || isSubmitting}>
            {isSubmitting ? m.common_saving() : m.setupform_save_setup()}
          </Button>
        </div>
      </div>

      <div className="grid w-full grid-cols-1 gap-4 p-4 sm:grid-cols-2">

        {fields}

        {gameId !== "ac-evo" && schema.length > 0 && (
          <div className="flex items-center justify-between sm:col-span-2">
            <span className="text-xs font-medium text-app-text-muted">{m.setupform_tunable_sections()}</span>
            <span className="text-app-caption text-app-text-muted">
              {coveredSections} / {schema.length} {m.setupform_covered()}
            </span>
          </div>
        )}

        {gameId === "ac-evo" ? (
          <div className="min-w-0 border-t border-app-border pt-5 sm:col-span-2">
            <AcEvoSetupContent settings={settings} carId={selectedCarId} onChange={setKnob} />
          </div>
        ) : schema.length > 0 && <FillForm sections={schema} settings={settings} onChange={setSettings} />}

      </div>
    </form>
  );
}
