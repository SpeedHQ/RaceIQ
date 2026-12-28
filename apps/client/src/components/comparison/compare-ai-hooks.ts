import type { AnalysisStaleReason } from "@raceiq/shared/racing/laps/lap-reprocess";
import { useCallback, useEffect, useState } from "react";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { isAiAnalysisConfigured, launchAiFeature } from "@raceiq/client-platform/settings/is-ai-configured";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { m } from "@raceiq/client-platform/messages";
import type { InputsAnalysis } from "./compare-ai-types";

type AnalysisStatus = { status?: "none" | "active" | "finished" | "failed"; error?: string };

export function useInputsAnalysis(lapAId: number, lapBId: number, panelOpen: boolean) {
  const [analysis, setAnalysis] = useState<InputsAnalysis | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [outdated, setOutdated] = useState<{ reason?: AnalysisStaleReason } | null>(null);

  const loadCached = useCallback(async () => {
    try {
      const res = await authenticatedFetch(`/api/laps/${lapAId}/compare/${lapBId}/inputs-analyse?cacheOnly=true`, { method: "POST" });
      if (!res.ok) return;
      const data = (await res.json()) as { analysis: string | object | null; cached: boolean; outdated?: boolean; staleReason?: AnalysisStaleReason };
      if (!data.cached || !data.analysis) return;
      const parsed = (typeof data.analysis === "string" ? JSON.parse(data.analysis) : data.analysis) as InputsAnalysis;
      setAnalysis({ ...parsed, pair: { lapAId, lapBId } });
      setOutdated(data.outdated === true ? { reason: data.staleReason } : null);
    } catch {
      /* cache probing is best-effort */
    }
  }, [lapAId, lapBId]);

  const run = useCallback(
    async (regenerate = false) => {
      setLoading(true);
      setError(null);
      try {
        const query = regenerate ? "?regenerate=true" : "";
        const res = await authenticatedFetch(`/api/laps/${lapAId}/compare/${lapBId}/inputs-analyse${query}`, { method: "POST" });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({ error: m.compare_unknown_error() }))) as { error?: string };
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        const data = (await res.json()) as { analysis: string | object | null };
        if (!data.analysis) throw new Error(m.compare_analyse_inputs_failed());
        const parsed = (typeof data.analysis === "string" ? JSON.parse(data.analysis) : data.analysis) as InputsAnalysis;
        setAnalysis({ ...parsed, pair: { lapAId, lapBId } });
        setOutdated(null);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : m.compare_analyse_inputs_failed());
      } finally {
        setLoading(false);
      }
    },
    [lapAId, lapBId],
  );

  const remove = useCallback(async () => {
    if (loading || deleting || !window.confirm("Delete inputs comparison? This cannot be undone.")) return;
    setDeleting(true);
    setError(null);
    try {
      const res = await authenticatedFetch(`/api/laps/${lapAId}/compare/${lapBId}/inputs-analyse`, { method: "DELETE" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setAnalysis(null);
      setOutdated(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : m.compare_analyse_inputs_failed());
    } finally {
      setDeleting(false);
    }
  }, [deleting, lapAId, lapBId, loading]);

  useEffect(() => {
    if (panelOpen) void loadCached();
  }, [panelOpen, loadCached]);
  useEffect(() => {
    if (!panelOpen) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const res = await fetch(`/api/laps/${lapAId}/compare/${lapBId}/inputs-analyse/status`);
        const status = (await res.json()) as AnalysisStatus;
        if (cancelled) return;
        if (status.status === "active") {
          setLoading(true);
          timer = setTimeout(() => void poll(), 1500);
        } else {
          if (status.status === "failed") setError(status.error ?? m.compare_analyse_inputs_failed());
          if (status.status === "finished") await loadCached();
          setLoading(false);
        }
      } catch {
        if (!cancelled) timer = setTimeout(() => void poll(), 3000);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [lapAId, lapBId, panelOpen, loadCached]);
  useEffect(() => {
    setAnalysis(null);
    setOutdated(null);
    setError(null);
  }, [lapAId, lapBId]);

  return { analysis, outdated, loading, error, deleting, run, remove };
}

export function useAiRunAction(aiConfigured: boolean, run: (regenerate?: boolean) => Promise<void>, configureAi: () => void) {
  return useCallback((regenerate = false) => launchAiFeature(aiConfigured, () => void run(regenerate), configureAi), [aiConfigured, configureAi, run]);
}

export function useComparisonAiSettings() {
  const { displaySettings } = useSettings();
  return { aiConfigured: isAiAnalysisConfigured(displaySettings) };
}
