import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { InputMarkerReferenceSelect, PracticeReferenceMarkers } from "@raceiq/overlays/ui";
import type { GameId } from "@raceiq/shared/games/ids";
import { DEFAULT_INPUT_MARKER_REFERENCE, inputMarkersSupported, isInputMarkerReference, type InputMarkerReference } from "@raceiq/shared/racing/live/input-markers";
import type { PracticeReferenceCatalog } from "@raceiq/shared/racing/practice/reference";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { getLocale } from "@raceiq/client-platform/runtime";
import { m } from "@raceiq/client-platform/messages";

interface Scope { gameId: GameId; carId: string; trackId: string }
interface Preference { reference: InputMarkerReference; lapId?: number }

function readPreference(key: string): Preference {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null") as Partial<Preference> | null;
    if (isInputMarkerReference(saved?.reference)) return {
      reference: saved.reference,
      lapId: Number.isSafeInteger(saved.lapId) && saved.lapId! > 0 ? saved.lapId : undefined,
    };
  } catch { /* Browser storage can be disabled. */ }
  return { reference: DEFAULT_INPUT_MARKER_REFERENCE };
}

async function fetchCatalog({ gameId, carId, trackId }: Scope, signal: AbortSignal): Promise<PracticeReferenceCatalog> {
  const query = new URLSearchParams({ carId, trackId });
  const res = await authenticatedFetch(`/api/practice/references?${query}`, { headers: { "X-Game-Id": gameId }, signal });
  if (!res.ok) throw new Error("practice_reference_catalog");
  return await res.json() as PracticeReferenceCatalog;
}

async function pinReference({ gameId, carId, trackId }: Scope, lapId: number, signal: AbortSignal): Promise<boolean> {
  const res = await authenticatedFetch("/api/practice/references/pin", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Game-Id": gameId },
    body: JSON.stringify({ carId, trackId, lapId }), signal,
  });
  if (!res.ok) return false;
  return (await res.json() as { ready: boolean }).ready;
}

function localizedLapDate(createdAt: string): string {
  const date = new Date(createdAt);
  return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat(getLocale(), { dateStyle: "medium" }).format(date);
}

function PracticeReferencePicker({ scope, storageKey, session }: { scope: Scope; storageKey: string; session: string }) {
  const [preference, setPreference] = useState(() => readPreference(storageKey));
  const unit = useTelemetryStore((state) => state.unitSystem);
  const catalog = useQuery({
    queryKey: ["practice-references", scope.gameId, scope.carId, scope.trackId],
    queryFn: ({ signal }) => fetchCatalog(scope, signal),
    enabled: preference.reference === "pinned",
  });
  const selected = catalog.data?.candidates.find((lap) => lap.id === preference.lapId);
  const pinnedId = preference.reference === "pinned" ? selected?.id : undefined;
  // Query keys isolate each session and pin. A late response cannot overwrite
  // another track/car or another browser's selection.
  const pin = useQuery({
    queryKey: ["practice-reference-pin", session, storageKey, pinnedId],
    queryFn: ({ signal }) => pinReference(scope, pinnedId!, signal),
    enabled: pinnedId !== undefined,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(preference)); } catch { /* Storage is optional. */ }
  }, [storageKey, preference]);

  return <section aria-label={m.overlays_markers_reference_label()} className="flex max-h-[45vh] shrink-0 flex-col gap-2 overflow-auto border-b border-app-border px-4 py-2">
    <div className="flex flex-wrap items-center gap-2">
      <InputMarkerReferenceSelect widgetTitle={m.overlays_markers_reference_label()} value={preference.reference}
        onChange={(reference) => setPreference((current) => ({ ...current, reference }))} practice />
      {preference.reference === "pinned" && <label className="flex items-center gap-2">
        <span>{m.overlays_markers_reference_pinned()}</span>
        <select value={pinnedId ?? ""} disabled={catalog.isPending}
          className="max-w-full rounded-md border border-app-border bg-app-surface px-2 py-1"
          onChange={(event) => setPreference((current) => ({ ...current, lapId: Number(event.target.value) || undefined }))}>
          <option value="">{catalog.isPending ? m.common_loading() : m.practice_reference_select_lap()}</option>
          {catalog.data?.candidates.map((lap) => <option key={lap.id} value={lap.id}>
            {m.practice_reference_lap_option({ time: formatLapTime(lap.lapTime), lap: String(lap.id), date: localizedLapDate(lap.createdAt) })}
          </option>)}
        </select>
      </label>}
      {(catalog.isError || pin.isError || pin.data === false || (preference.reference === "pinned" && catalog.data?.candidates.length === 0)) && <span role="status">{m.practice_reference_unavailable()}</span>}
    </div>
    <PracticeReferenceMarkers unit={unit} reference={preference.reference} pinnedLapId={pin.data ? pinnedId : undefined} />
  </section>;
}

export function LivePracticeReferences({ gameId }: { gameId: GameId }) {
  const currentSession = useTelemetryStore((state) => state.serverStatus?.currentSession);
  const sessionId = useTelemetryStore((state) => state.telemetryFrame?.sessionId);
  const streamId = useTelemetryStore((state) => state.telemetryFrame?.streamId);
  const practice = useTelemetryStore((state) => state.telemetryFrame?.context.inputMarkers?.practiceReferencesAvailable);
  const carId = currentSession?.carId;
  const trackId = currentSession?.trackId;
  if (!currentSession || !practice || currentSession.id !== sessionId
    || !carId || !trackId || carId === "-1" || trackId === "-1" || !inputMarkersSupported(gameId)) return null;
  const storageKey = `raceiq:practice-reference:${JSON.stringify([gameId, carId, trackId])}`;
  return <PracticeReferencePicker key={storageKey} scope={{ gameId, trackId, carId }} storageKey={storageKey} session={`${streamId}:${currentSession.id}`} />;
}
