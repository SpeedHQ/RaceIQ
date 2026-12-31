import type { AnalysisStaleReason } from "@raceiq/shared/racing/laps/lap-reprocess";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { isAiAnalysisConfigured, launchAiFeature } from "@raceiq/client-platform/settings/is-ai-configured";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";

const POLL_MS = 1500;
const POLL_AFTER_FAILURE_MS = 3000;

export interface SavedReport<T> {
  report: T;
  outdated?: boolean;
  staleReason?: AnalysisStaleReason;
}

/** The server calls behind one report. Keep it stable while the lap or pair stays the same. */
export interface ReportSource<T> {
  /** The lap or pair the report belongs to. */
  key: string;
  /** The saved report. Never starts a run. */
  load: () => Promise<SavedReport<T> | null>;
  status: () => Promise<{ status?: "none" | "active" | "finished" | "failed"; error?: string }>;
  run: (regenerate: boolean) => Promise<SavedReport<T>>;
  remove: () => Promise<void>;
}

interface ReportState<T> {
  key: string | null;
  report: T | null;
  outdated: { reason?: AnalysisStaleReason } | null;
  loading: boolean;
  deleting: boolean;
  error: string | null;
}

const emptyState = <T,>(key: string | null): ReportState<T> => ({ key, report: null, outdated: null, loading: false, deleting: false, error: null });
const saved = <T,>({ report, outdated, staleReason }: SavedReport<T>) => ({ report, outdated: outdated ? { reason: staleReason } : null });
const errorText = (error: unknown) => (error instanceof Error ? error.message : m.aipanel_fetch_failed());

/** One AI report with its run. A page holds it, so closing a panel loses neither. */
export function useReport<T>(source: ReportSource<T> | null) {
  const key = source?.key ?? null;
  const [state, setState] = useState(() => emptyState<T>(key));
  if (state.key !== key) setState(emptyState(key));
  const { report, outdated, loading, deleting, error } = state;
  // A run or a removal makes every earlier answer about the saved report old.
  const revision = useRef(0);

  // An answer for a lap or pair that is no longer shown is dropped.
  const change = useCallback((patch: Partial<ReportState<T>>) => {
    setState((current) => (current.key === key ? { ...current, ...patch } : current));
  }, [key]);

  useEffect(() => {
    if (!source) return;
    const started = revision.current;
    let ended = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const isOld = () => ended || revision.current !== started;
    const load = async () => {
      const found = await source.load().catch(() => null);
      if (found && !isOld()) change(saved(found));
    };
    const poll = async () => {
      try {
        const { status, error: failure } = await source.status();
        if (isOld()) return;
        if (status === "active") {
          change({ loading: true });
          timer = setTimeout(() => void poll(), POLL_MS);
          return;
        }
        if (status === "finished") await load();
        if (isOld()) return;
        change({ loading: false, ...(status === "failed" && { error: failure ?? m.aipanel_unknown_error() }) });
      } catch {
        if (!isOld()) timer = setTimeout(() => void poll(), POLL_AFTER_FAILURE_MS);
      }
    };
    void load();
    void poll();
    return () => {
      ended = true;
      clearTimeout(timer);
    };
  }, [source, change]);

  const run = useCallback(async (regenerate = false) => {
    if (!source) return;
    revision.current += 1;
    change({ loading: true, error: null });
    try {
      change(saved(await source.run(regenerate)));
    } catch (failure) {
      change({ error: errorText(failure) });
    } finally {
      change({ loading: false });
    }
  }, [source, change]);

  /** Empties what is shown, for when the server has already dropped the report. */
  const forget = useCallback(() => {
    if (!loading) revision.current += 1;
    change({ report: null, outdated: null, error: null });
  }, [loading, change]);

  const remove = useCallback(async () => {
    if (!source || loading || deleting) return;
    revision.current += 1;
    change({ deleting: true, error: null });
    try {
      await source.remove();
      change({ report: null, outdated: null });
    } catch (failure) {
      change({ error: errorText(failure) });
    } finally {
      change({ deleting: false });
    }
  }, [source, loading, deleting, change]);

  return { report, outdated, loading, deleting, error, run, remove, forget };
}

export type Report<T> = ReturnType<typeof useReport<T>>;

/** Runs a report, or opens the AI settings while no provider is set up. */
export function useReportLaunch(run: Report<unknown>["run"]) {
  const { displaySettings } = useSettings();
  const navigate = useNavigate();
  const configured = isAiAnalysisConfigured(displaySettings);
  const launch = useCallback(
    (regenerate: boolean) => launchAiFeature(configured, () => void run(regenerate), () => void navigate({ to: "/settings/$section", params: { section: "ai" } })),
    [configured, run, navigate],
  );
  return { configured, launch };
}
