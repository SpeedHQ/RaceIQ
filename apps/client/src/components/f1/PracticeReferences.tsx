import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { PracticeReferenceCatalog } from "@raceiq/shared/racing/practice/reference";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { exportLapsZip, importLapsZip } from "@raceiq/client-platform/media/lap-export";
import { client } from "@/lib/rpc";
import { m } from "@raceiq/client-platform/messages";

function preferenceKey(trackId: string, carId: string): string {
  return `practice-reference:f1-2025:${JSON.stringify([trackId, carId])}`;
}

function useReferencePreference(trackId: string, carId: string) {
  const key = preferenceKey(trackId, carId);
  const [selection, setSelection] = useState(() => {
    try {
      const saved = localStorage.getItem(key);
      return saved && (/^(personal-best|next-step|fastest)$/.test(saved) || /^lap:[1-9]\d*$/.test(saved)) ? saved : "personal-best";
    } catch { return "personal-best"; }
  });
  const [tolerance, setTolerance] = useState("0.2");
  const value = Number(tolerance);
  const validTolerance = tolerance.trim() !== "" && Number.isFinite(value) && value >= 0 && value <= 10;
  const choose = (next: string) => {
    setSelection(next);
    try { localStorage.setItem(key, next); } catch { /* Storage may be unavailable. */ }
  };
  return { key, selection, setSelection, choose, tolerance, setTolerance, value, validTolerance };
}

function useReferenceCatalog(trackId: string, carId: string, value: number, validTolerance: boolean) {
  const catalog = useQuery({
    queryKey: ["practice-references", "f1-2025", trackId, carId, value],
    enabled: !!trackId && trackId !== "-1" && !!carId && carId !== "-1" && validTolerance,
    staleTime: 15_000,
    queryFn: async () => {
      const response = await client.api.practice.references.$get({ query: { trackId, carId, tolerancePercent: String(value) } }, { headers: { "X-Game-Id": "f1-2025" } });
      if (!response.ok) throw new Error("Reference catalog unavailable");
      return response.json() as Promise<PracticeReferenceCatalog>;
    },
  });
  return catalog;
}

function useSelectedReference(catalog: ReturnType<typeof useReferenceCatalog>, preference: ReturnType<typeof useReferencePreference>, onReference?: (lap: LapMeta | null) => void) {
  const { key, selection, setSelection } = preference;
  const data = catalog.data;
  const customId = selection.startsWith("lap:") ? Number(selection.slice(4)) : null;
  const selected = customId !== null ? data?.candidates.find((lap) => lap.id === customId) ?? null
    : selection === "next-step" ? data?.nextStep ?? null
      : selection === "fastest" ? data?.fastest ?? null : data?.personalBest ?? null;
  useEffect(() => { onReference?.(selected); return () => onReference?.(null); }, [onReference, selected]);
  useEffect(() => {
    if (data && customId !== null && !data.candidates.some((lap) => lap.id === customId)) {
      setSelection("personal-best");
      try { localStorage.setItem(key, "personal-best"); } catch { /* Storage may be unavailable. */ }
    }
  }, [customId, data, key, setSelection]);
  return selected;
}

function useReferenceArchives() {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const imported = useMutation({
    mutationFn: (file: File) => importLapsZip(file, "others"),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ["practice-references"] }); void queryClient.invalidateQueries({ queryKey: ["laps"] }); },
  });
  const downloaded = useMutation({ mutationFn: (id: number) => exportLapsZip({ lapIds: [id] }) });
  return { input, imported, downloaded };
}

function usePracticeReferences(trackId: string, carId: string, onReference?: (lap: LapMeta | null) => void) {
  const preference = useReferencePreference(trackId, carId);
  const { value, validTolerance } = preference;
  const catalog = useReferenceCatalog(trackId, carId, value, validTolerance);
  const selected = useSelectedReference(catalog, preference, onReference);
  const archives = useReferenceArchives();
  const data = catalog.data;
  const { input, imported, downloaded } = archives;
  const gap = selected && data?.personalBest ? (selected.lapTime / data.personalBest.lapTime - 1) * 100 : null;
  const option = (label: string, lap: LapMeta | null | undefined) => `${label} · ${lap ? formatLapTime(lap.lapTime) : m.analyse_unavailable()}`;
  return { ...preference, input, catalog, data, selected, imported, downloaded, gap, option };
}

type ReferenceState = ReturnType<typeof usePracticeReferences>;

function ReferenceSelector({ state }: { state: ReferenceState }) {
  const { selection, choose, tolerance, setTolerance, validTolerance, data, option } = state;
  return <>
    <SearchSelect value={selection} onChange={choose} ariaLabel={m.practice_reference_title()} options={[
      { value: "personal-best", label: option(m.practice_reference_personal(), data?.personalBest) },
      { value: "next-step", label: option(m.practice_reference_step(), data?.nextStep) },
      { value: "fastest", label: option(m.practice_reference_fastest(), data?.fastest) },
      ...(data?.candidates ?? []).map((lap) => ({ value: `lap:${lap.id}`, label: `${formatLapTime(lap.lapTime)} · ${lap.ownership === "others" ? m.import_ownership_others() : m.import_ownership_mine()} · #${lap.id}` })),
    ]} />
    <label className="flex items-center gap-2 text-xs text-app-text-muted">{m.practice_reference_tolerance()} <Input type="number" min="0" max="10" step="0.1" value={tolerance} onChange={(event) => setTolerance(event.target.value)} aria-invalid={!validTolerance} className="w-20" /> %</label>
  </>;
}

function ReferenceStatus({ state }: { state: ReferenceState }) {
  const { catalog, selected, gap } = state;
  if (catalog.isFetching) return <p>{m.common_loading()}</p>;
  if (catalog.isError) return <p>{m.common_error()}</p>;
  if (!selected) return <p className="text-xs text-app-text-muted">{m.practice_reference_missing()}</p>;
  const owner = selected.ownership === "others" ? m.import_ownership_others() : m.import_ownership_mine();
  const delta = gap === null ? "" : ` · ${gap >= 0 ? "+" : ""}${gap.toFixed(2)}%`;
  return <div className="text-xs text-app-text-muted">
    <p>{formatLapTime(selected.lapTime)} · {owner} · {selected.createdAt}{delta}</p>
    <p>{m.practice_reference_conditions()}</p>
  </div>;
}

function ReferenceDetails({ state }: { state: ReferenceState }) {
  const target = state.data?.targetSeconds;
  return <>
    <ReferenceStatus state={state} />
    {target != null && <p className="text-xs text-app-text-muted">{m.practice_reference_target({ time: formatLapTime(target) })}</p>}
  </>;
}

function ReferenceArchives({ state }: { state: ReferenceState }) {
  const { input, selected, imported, downloaded } = state;
  return <>
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" size="sm" onClick={() => input.current?.click()} disabled={imported.isPending}>{m.practice_reference_import()}</Button>
      <Button type="button" variant="outline" size="sm" onClick={() => selected && downloaded.mutate(selected.id)} disabled={!selected || downloaded.isPending}>{m.label_download()}</Button>
      <input ref={input} type="file" accept=".zip,application/zip" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) imported.mutate(file); }} />
    </div>
    {imported.isSuccess && <p role="status" className="text-xs text-app-text-muted">{m.session_imported({ count: imported.data.imported, skipped: imported.data.skipped ? m.session_skipped({ count: imported.data.skipped }) : "" })}</p>}
    {imported.data?.errors.map((error, index) => <p key={`${index}:${error}`} role="alert" className="text-xs text-status-danger">{error}</p>)}
    {(imported.isError || downloaded.isError) && <p role="alert" className="text-xs text-status-danger">{m.common_error()}</p>}
  </>;
}

export function PracticeReferences({ trackId, carId, onReference }: { trackId: string; carId: string; onReference?: (lap: LapMeta | null) => void }) {
  const state = usePracticeReferences(trackId, carId, onReference);
  return <div className="mt-3 flex flex-col gap-2 border-t border-app-border pt-3">
    <h3 className="text-xs font-semibold text-app-text-muted">{m.practice_reference_title()}</h3>
    <ReferenceSelector state={state} />
    <ReferenceDetails state={state} />
    <ReferenceArchives state={state} />
  </div>;
}
