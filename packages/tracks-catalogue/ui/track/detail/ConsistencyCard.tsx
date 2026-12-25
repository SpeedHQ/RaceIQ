import type { DashboardConsistency } from "@raceiq/shared/racing/sessions/dashboard";
import { Info } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@raceiq/client-ui/tooltip";
import { EmptyStateOverlay } from "@raceiq/client-ui/empty-state-overlay";
import { Skeleton } from "@raceiq/client-ui/skeleton";
import { m } from "@raceiq/client-platform/messages";

const PANEL_CLASS = "flex min-w-0 flex-1 flex-col rounded-lg border border-app-border bg-app-surface-alt/30";

const HISTOGRAM_BINS = [
  { label: "<0.1", interval: "<0.1 s" },
  { label: "0.1", interval: "0.1–<0.2 s" },
  { label: "0.2", interval: "0.2–<0.5 s" },
  { label: "0.5", interval: "0.5–<1 s" },
  { label: "1", interval: "1–<2 s" },
  { label: "2", interval: "2–5 s (inclusive)" },
  { label: ">5", interval: ">5 s" },
] as const;

function InsightInfo({ label, content }: { label: string; content: string }) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger
          render={<button type="button" aria-label={label} className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-app-text-muted hover:text-app-text focus-visible:outline-2 focus-visible:outline-app-accent" />}
        >
          <Info className="size-3.5" aria-hidden="true" />
        </TooltipTrigger>
        <TooltipContent role="tooltip">{content}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export function ConsistencyCard({ consistency, loading = false, error = false, fill = false }: {
  consistency: DashboardConsistency;
  loading?: boolean;
  error?: boolean;
  /** Fill the parent's height instead of the dashboard's fixed sparkline height. */
  fill?: boolean;
}) {
  const { sessions, averageStandardDeviation, deviations } = consistency;
  const step = (320 - 16) / HISTOGRAM_BINS.length;
  const maxCount = Math.max(2, Math.ceil(Math.max(0, ...deviations) / 2) * 2);
  const status = loading ? m.home_insights_analytics_loading() : error ? m.home_insights_analytics_error() : null;

  return (
    <section aria-busy={loading} aria-labelledby="insights-consistency-title" className={fill ? `${PANEL_CLASS} h-full min-h-[160px] p-2` : `${PANEL_CLASS} h-[160px] p-2`}>
      <div className="flex min-h-6 shrink-0 flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="flex items-center gap-1">
          <h2 id="insights-consistency-title" className="text-app-heading font-semibold text-app-text">{m.home_insights_consistency_title()}</h2>
          <InsightInfo label={m.home_insights_consistency_title()} content={m.home_insights_consistency_note()} />
        </div>
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <p className={`whitespace-nowrap font-mono text-app-heading font-semibold tabular-nums ${loading || error || averageStandardDeviation == null ? "text-app-text-muted" : "text-app-text"}`}><Skeleton loading={loading && !error}>{loading || error || averageStandardDeviation == null ? "—" : `±${averageStandardDeviation.toFixed(2)} s`}</Skeleton></p>
          <p className="whitespace-nowrap text-app-compact tabular-nums text-app-text-muted"><Skeleton loading={loading && !error}>{loading || error || averageStandardDeviation == null ? "—" : m.home_insights_sample_count({ count: sessions })}</Skeleton></p>
        </div>
      </div>
      <Skeleton loading={loading && !error} shape="chart" className="relative mt-1 min-h-0 flex-1">
        <div className="flex h-full flex-col">
        {averageStandardDeviation == null || status ? (
          <>
            <div className="min-h-0 flex-1" />
            {error && <p className="sr-only text-status-danger">{m.home_insights_analytics_error()}</p>}
          </>
        ) : (
          <svg viewBox="0 0 320 88" preserveAspectRatio="none" className="block h-0 w-full flex-1" role="group" aria-label={m.home_insights_deviation_bins_label()}>
            <title>{m.home_insights_deviation_bins_label()}</title>
            {HISTOGRAM_BINS.map((_, visualIndex) => {
              const index = HISTOGRAM_BINS.length - 1 - visualIndex;
              const bin = HISTOGRAM_BINS[index]!;
              const count = deviations[index] ?? 0;
              const x = 8 + visualIndex * step;
              const width = step - 4;
              const height = count / maxCount * 76;
              return (
                <g key={bin.label} role="img" aria-label={`${bin.interval}: ${count}`} tabIndex={0} className="focus-visible:outline-2 focus-visible:outline-app-accent">
                  <title>{`${bin.interval}: ${count}`}</title>
                  <rect x={x} y={88 - height} width={width} height={height} rx="2" fill={index === 0 ? "var(--app-accent)" : "var(--app-text-muted)"} />
                </g>
              );
            })}
          </svg>
        )}
        <div aria-hidden="true" className="grid shrink-0 px-[2.5%] pt-1 text-center font-mono text-app-caption leading-tight text-app-text-muted" style={{ gridTemplateColumns: `repeat(${HISTOGRAM_BINS.length}, minmax(0, 1fr))` }}>
          {HISTOGRAM_BINS.map((_, visualIndex) => {
            const bin = HISTOGRAM_BINS[HISTOGRAM_BINS.length - 1 - visualIndex]!;
            return <span key={bin.label} title={bin.interval}>{bin.label}<br />s</span>;
          })}
        </div>
        </div>
        {error && <p aria-hidden="true" className="pointer-events-none absolute inset-0 grid place-items-center text-app-detail text-status-danger">{m.home_insights_analytics_error()}</p>}
        {averageStandardDeviation == null && !loading && !error && <EmptyStateOverlay />}
      </Skeleton>
      {(loading || error) && <p className="sr-only" role={error ? "alert" : "status"}>{status}</p>}
    </section>
  );
}
